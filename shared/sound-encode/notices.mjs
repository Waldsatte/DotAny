// What LAME's licence (LGPL) asks a program carrying it to say: where its source is, that it was not changed, and where
// the library sits so a person can put in their own build. The library is a separate file on both systems, in a
// different place on each, so a program's licence page (shared/scripts/notices.mjs) gets one notice per system.
//
//   import { lameNotices } from '../../shared/sound-encode/notices.mjs';
//   notices: { before: [...lameNotices(), …] }
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

/** LAME's notice and licence text, once for Windows (libmp3lame.dll) and once for the Mac (libmp3lame.dylib). */
export function lameNotices() {
  const copying = readFileSync(join(HERE, 'vendor', 'lame-3.100', 'COPYING'), 'utf8');
  const notice = (file, where) => ({
    title: `LAME 3.100, the MP3 encoder in ${file}`,
    text:
      "This program uses LAME (https://lame.sourceforge.io), under the GNU Lesser General Public License, printed below.\nIts source code is in the folder shared/sound-encode/vendor/lame-3.100 of DotAny's source, and is also available from the address above.\nLAME's decoder is not included. LAME was not modified, apart from leaving those files out.\n"
      + `${file} ${where} and is loaded when an MP3 is saved: you may replace it with your own build of LAME.\n\n`
      + copying,
  });
  return [
    { ...notice('libmp3lame.dll', 'sits beside the program'), on: 'windows' },
    { ...notice('libmp3lame.dylib', "sits in the app's Contents/Frameworks folder"), on: 'mac' },
  ];
}
