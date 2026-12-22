# Third-party notices

DotAny's own code is under the MIT License ([`LICENSE`](LICENSE)). This file lists what in the repository is under
another licence: one program, the fonts, and code written by other projects. Each item's full licence text sits in the
folder named beside it.

## DotAny Books: GPL-3.0-or-later

`books/` (DotAny Books) is licensed under the GNU General Public License, version 3 or (at your option) any later
version: see [`books/LICENSE`](books/LICENSE). It contains DjVu.js, whose library is under GPL-2.0-or-later, which
requires this. The MIT code in `shared/` that Books is built from stays MIT in its own files; the Books program as a
whole is GPL.

## Fonts

Fonts keep their own licences, which are not MIT.

| Folder | Font | Licence | Licence text |
| :--- | :--- | :--- | :--- |
| `shared/fonts/` | Stack Sans Text, Stack Sans Headline | SIL Open Font License 1.1 | `OFL-StackSans.txt` |
| `shared/fonts/` | Noto Sans JP DotAny (Noto Sans JP cut to the common kanji and renamed) | SIL Open Font License 1.1 | `OFL-NotoSansJP.txt` |
| `shared/fonts/` | Pretendard | SIL Open Font License 1.1 | `OFL-Pretendard.txt` |
| `shared/fonts/` | Onest DotAny (Onest cut to Cyrillic, resized and renamed) | SIL Open Font License 1.1 | `OFL-Onest.txt` |
| `shared/fonts/` | HarmonyOS Sans SC, HarmonyOS Sans TC | HarmonyOS Sans Fonts License Agreement | `LICENSE-HarmonyOS-Sans.txt` |
| `books/fonts/` | Noto Serif SC (the variable font and the slices cut from it in `serif/`) | SIL Open Font License 1.1 | `OFL-NotoSerifSC.txt` |
| `text/fonts/` | JetBrains Mono | SIL Open Font License 1.1 | `OFL-JetBrainsMono.txt` |
| `text/fonts/` | Unscii 16 | Public domain | `Unscii-PUBLIC-DOMAIN.txt` |
| `academic/fonts/` | JetBrains Mono | SIL Open Font License 1.1 | `OFL-JetBrainsMono.txt` |
| `pdf/src-tauri/fonts/` | Carlito (carried in the macOS build only) | SIL Open Font License 1.1 | `OFL-Carlito.txt` |

The HarmonyOS Sans agreement allows the fonts to be redistributed unmodified with software, not on their own, and asks
that software using them says so.

## Code from other projects kept in this repository

| Folder | Code | Licence |
| :--- | :--- | :--- |
| `shared/sound-encode/vendor/lame-3.100/` | LAME 3.100 (MP3 encoder) | LGPL-2.0 (`COPYING`) |
| `shared/sound-encode/vendor/flac/` | libFLAC | BSD-3-Clause (`COPYING.Xiph`) |
| `shared/sound/vendor/libopenmpt/` | libopenmpt | BSD-3-Clause (`LICENSE`) |
| `shared/unpack/vendor/libarchive/` | libarchive | BSD-2-Clause (`COPYING`) |
| `books/vendor/djvujs/` | DjVu.js | GPL-2.0-or-later for the library (`LICENSE.md`, `GNU_GPL_v2`) |

LAME is built as a library of its own, `libmp3lame.dll` on Windows and `libmp3lame.dylib` on macOS, which the programs
load when they run, so it can be replaced with one built from its source.

## Licence texts for code that is downloaded or compiled in

Some code reaches a program without a package in this repository to carry its licence. Its licence text is kept here
so the program's licence page can show it.

| Where | What it covers |
| :--- | :--- |
| `academic/scripts/Tectonic-LICENSE.txt` | Tectonic (MIT), the LaTeX engine Academic downloads beside itself |
| `academic/scripts/Typst-LICENSE.txt`, `Typst-NOTICE.txt` | Typst (Apache-2.0), the Typst engine Academic downloads beside itself |
| `academic/scripts/biber-LICENSE.txt` | biber (Artistic License 2.0), bibliographies for biblatex, downloaded with the engines |
| `academic/scripts/TeXLive-LICENSE.TL.txt` | TeX Live 2025, the LaTeX packages Academic installs and fetches |
| `academic/scripts/OpenJPEG-LICENSE.txt`, `pdf/scripts/OpenJPEG-LICENSE.txt` | OpenJPEG (BSD-2-Clause), compiled into PDF.js's worker |
| `molecule/licenses/indigo/` | The libraries compiled into the Indigo WebAssembly module Molecule uses; see the `README.md` there |
| `text/scripts/upstream-licences/` | Three Rust crates published without their licence file |
| `shared/upstream-licences/` | Lucide icons (ISC), drawn into each program's generated `src/icons.js` |
| `hub/src/emoji/LICENSE-GRAPHICS` | Twemoji 17.0.3 (CC-BY 4.0), the emoji pictures in `hub/src/emoji/`, made into `hub/src/emoji.js` |

## Libraries from crates.io and npm

Every program lists each library compiled or bundled into it, with its licence text, on its Licenses & Credits page
(Settings › About). Each program's page build generates it from the libraries actually built in
(`shared/scripts/notices.mjs`; Text has its own, `text/scripts/notices.mjs`) and writes it to the program's
`src/notices.generated.js`. The crates under the Mozilla Public License 2.0 are used unmodified, as
published on crates.io, where their source is; the page lists where.
