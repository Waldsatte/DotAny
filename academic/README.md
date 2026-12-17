# DotAny Academic

A LaTeX and Typst editor for papers and theses, with the typeset pages beside the source. LaTeX is set by
[Tectonic](https://tectonic-typesetting.github.io) (XeTeX, with BibTeX and [biber](https://github.com/plk/biber)),
Typst documents by [Typst](https://typst.app); a TeX distribution or a Typst already installed on the computer is used
in their place (below). It is a [Tauri 2](https://tauri.app) program: a page in `src/` (plain
JavaScript, built with esbuild), a Rust program in `src-tauri/`, and the typesetting in `engine/`, a crate of its own.

The page has the source on one side and the typeset pages on the other, with an outline of the paper's files and
sections. A line written points at the place it lands on the page, and a click on the page brings back the line.

## Formats

| Format | Opens | Can be saved as |
|---|---|---|
| LaTeX (`.tex`, `.ltx`) | yes | LaTeX, Word (`.docx`), PDF |
| Typst (`.typ`) | yes | Typst, PDF |
| BibTeX (`.bib`) | yes | BibTeX |

## How a paper is opened and saved

Opening a file opens the paper it belongs to (`engine/src/project.rs`). From the file's folder it looks up to three
folders higher for a `.tex`, `.ltx` or `.typ` file that pulls it in with `\input`, `\include`, `\subfile`, `\import`
or Typst's `#include`; that file's folder is the project. Everything TeX or Typst could use there is read (sources,
`.bib`, styles and classes, pictures and fonts, and the data and code files a document reads while it is set, such as
`.csv` tables for pgfplots and source files for `\lstinputlisting`), skipping hidden folders and `node_modules`, at
most 4000 files six folders deep. Text files are read as UTF-8, or as GB18030 when they aren't UTF-8 but are valid
GB18030 (older Chinese files saved in GBK); such a file is written back in GB18030, and the status line names its
encoding. A `.bib` opened alone is a project of one file. A folder dropped on the window is read the same way, and
the page names its main file.

A save writes back into that folder in one order: renames first, then each changed file (written whole or not at all),
then pictures added since the last save. Save As into another folder brings the old folder's pictures along. A file
deleted from the outline goes to the Recycle Bin (on other systems the Trash), not straight off the disk. No name may
point outside the project.

## How a project is typeset

`engine/` (`dotany-academic-engine`) keeps each window's project in a folder of its own under the system's temporary
folder, for as long as the window is open. The page sends only the files that changed since the last run
(`stage_file`, as raw bytes), then asks for a run (`typeset`). Because what TeX wrote down last time (`.aux`, `.toc`,
`.bbl`) stays in the folder, one TeX pass is enough after the first run; when that pass changes what TeX wrote down,
the answer says `again` and the page asks once more. When TeX stops in one of those files instead of the source (an
`.aux` cut off mid-line, a `.bbl` written for a style the document no longer loads), they are deleted and the document
is set from the start, once. The PDF is fetched on its own (`typeset_pdf`).

On Windows, when the system's temporary folder has a character outside ASCII in its path (a Chinese user name, for
one), Tectonic's runs get a temporary folder under `%ProgramData%\DotAny\Academic` instead: biber, which Tectonic runs
in a folder of its own there, can't open its input files under such a path.
The bundled biber is a packed Perl program that writes its interpreter and libraries out on its first run. It is
pointed (`PAR_GLOBAL_TMPDIR`) at a `biber` folder in Academic's data folder rather than the temporary folder, where
security software may refuse an .exe and biber then stops with exit code 255; under a user name outside ASCII the folder
is under `%ProgramData%\DotAny\Academic` instead.

A main file whose name has such a character (`论文.tex`) or a space (`main (1).tex`, which Tectonic quotes when it
names the `.bcf` biber is given) is set as a copy beside it, `dotany-main.tex`. The copy's name is put back in the log
and in SyncTeX.

Before a LaTeX run (`engine/src/prepare.rs`):

- The main file gets `\RequirePackage{dotany-xetex}` on its first line, so no line moves. That package
  (`engine/src/dotany-xetex.sty`) has graphicx read EPS pictures as bitmaps, and swaps the Adobe-35 families that
  pdfLaTeX templates name (`times`, `mathptmx`, `helvet` …) for the TeX Gyre faces, which XeTeX can use. It also
  tells fontspec and unicode-math the files of the fonts that come with TeX when a document names them by name
  (`FandolSong`, `TeX Gyre Termes`, `Latin Modern Math` …), which Tectonic finds only by file name, and sets minted's
  verbatim mode, since the engine doesn't run Pygments.
- On Windows the main file's first line also tells TeX which system it runs on, which Tectonic leaves unknown; ctex
  and the classes that ask then use the system's SimSun, SimHei, KaiTi and FangSong instead of the Fandol fonts.
- Fonts named by file (`\setCJKmainfont{SIMSUN.TTC}`) are also looked for in the system's font folders, after the
  project's own folders.
- EPS pictures, which XeTeX's driver cannot read, are written as PNG: the preview inside a DOS EPS file, or an empty
  frame the size of the bounding box.
- The preview PDF is written without compression, which halves the time of the last step for a thesis with photographs.

After a run (`engine/src/logs.rs`), the answer says where TeX or Typst stopped (file, line, message), which references,
citations and labels LaTeX warned of, which lines are wider than the text block, which fonts were swapped and which
characters had no shape. Without a network, a package that isn't in the cache is reported as missing; for a minute
after that, runs read the cache only instead of waiting for the network again. While the family's Offline Mode is on
(`dotany_base::family::offline`), every run reads the cache only (`Engine::set_without_network`).

A template that keeps its classes or bibliography styles in a folder of its own (`bst/`) has that folder searched too.

## Citing from Zotero

While a citation is written (`\cite{`, the natbib and biblatex citation commands, Typst's `@`), the list offers the
works of the writer's [Zotero](https://www.zotero.org) library that match what was typed, beside the entries of the
project's `.bib`. They come from the local API that the Zotero desktop program (7 and later) serves at
`http://127.0.0.1:23119/api/`, so nothing leaves the computer; the program asks through the system's `curl`, without a
proxy. A work picked is fetched as Zotero's own BibTeX export and written into the `.bib` like a work found by its DOI:
only the fields a reference list uses are kept, under the citation key it has in Zotero (its Citation Key field, or the
key Better BibTeX pinned in Extra), or else a key made from the first author's family name and the year. Works the
`.bib` already has (the same DOI, key or title) are not offered again.

Zotero's local API is off until it is allowed in Zotero (Settings › Advanced, "Allow other applications on this
computer to communicate with Zotero"). Before anything is typed, the list's last row says what is missing: that
setting, Zotero not running (when its data folder is in the home folder), or a Zotero older than 7. Only the personal
library is searched, not group libraries.

The project's `.bib` files are also watched on disk. One written by another program, such as Better BibTeX's automatic
export, is taken in when it has no unsaved changes in the window; unsaved changes win, and the next save writes them.

## Engines

The engines don't ship with the program. The first time it opens, the program downloads its typesetting kit
(`src-tauri/src/kit.rs`) into its data folder, while the window shows how far it has come and LaTeX.js sets the pages
meanwhile. What the kit is and where the engines are found (`engine/src/engines.rs`) is the engine crate's, so that
another program typesetting with the kit, such as the `dotany` console program, finds it the same way:

```
engines/
  tectonic.exe
  typst.exe
  biber.exe       run by Tectonic for biblatex bibliographies
  texmf/          packages found before the bundle
  kit.txt         the files the kit was made from
packages/         Tectonic's cache; the kit brings the packages the papers people write most use
```

`src-tauri/kit.json` names the kit's files, at the address it gives, with each file's size and SHA-256: a file is
taken only when its SHA-256 is the one written there. A download cut short is taken up where it stopped the next time
the program opens; without a network the window says so and offers to try again. In Offline Mode nothing is
downloaded, a download under way stops, and the window says why; turning Offline Mode off starts it again. The kit is two `.tar.xz` files for
each system: the engines, made from their makers' releases by `scripts/make-kit.sh` (each download checked against
the checksum its maker publishes), and the packages, the same for every system (Chinese theses, the common journal
templates, biblatex). A file there is never changed: a new kit has new names, and a program that lists them downloads
them again.

For development, engines laid out as above in `engines/` beside the program, or in the folder named by
`DOTANY_ACADEMIC_ENGINES`, are used as they are, and nothing is downloaded; `bundle.txt` there can name another
bundle (a URL, or a path to a .ttb file).

Tectonic fetches the LaTeX packages a document uses the first time it needs them, from the bundle named on the first
line of `bundle.txt` (`engines/bundle.txt` in this folder, built into the program), and keeps them in the program's
data folder (`packages/`). A bundle is a TeX Live tree packed as
one `.ttb` file (made with `tectonic -X bundle create` from a TeX Live tarball); over the network Tectonic reads its
index once and then only the files a document uses. Without `bundle.txt` Tectonic uses its own default bundle, TeX
Live 2022, whose packages are too old for some current thesis classes (fduthesis stops on its ctex). biber's version
has to be the one the bundle's biblatex asks for: 2.20 for TeX Live 2025. A path in `bundle.txt` is handed to Tectonic
as a `file:` URL, because Tectonic reads a Windows path such as `C:\b.ttb` as a URL and finds no bundle.

Two things to check in a bundle made with Tectonic 0.17's `bundle create`: run on Windows, it writes the index's paths
with `\` (`texlive\tex/latex/...`), which Tectonic cannot look up, so they need `/`; and Tectonic matches file names
exactly where TeX Live ignores case, so classes that load `libertinusmath-regular.otf` (acmart, thuthesis) only find
`LibertinusMath-Regular.otf` if the index also lists the font under its lowercase name.

Tectonic 0.17.0 opens its connection to a `.ttb` bundle only on its weekly check of the bundle, so a package fetched
between two checks makes it panic ([tectonic#1410](https://github.com/tectonic-typesetting/tectonic/pull/1410)).
When a run ends that way, the engine removes the record of the last check and runs once more.

## A TeX distribution or Typst already installed

When the program starts it looks for a TeX distribution and a Typst on the computer (`engine/src/installed.rs`),
without running them: in each folder on the PATH, then where their installers put them. A TeX distribution is a
folder with both `pdflatex` and `xelatex` in it:

| | Windows | macOS |
|---|---|---|
| TeX Live | `C:\texlive\<year>\bin\windows` (`win32`, `win64` before 2023), newest year first | `/Library/TeX/texbin` (MacTeX), `/usr/local/texlive/<year>/bin/universal-darwin` |
| TinyTeX | `%APPDATA%\TinyTeX\bin\windows`; `%ProgramData%\TinyTeX\bin\windows`, where its installer puts it when `%APPDATA%` has a space or a character outside ASCII | `~/Library/TinyTeX/bin/…`, `~/.TinyTeX/bin/…` |
| MiKTeX | `%LOCALAPPDATA%\Programs\MiKTeX\miktex\bin\x64`, `%ProgramFiles%\MiKTeX\miktex\bin\x64` | on the PATH, `/usr/local/bin`, `/opt/homebrew/bin` |
| Typst | the PATH, `~\.cargo\bin`, winget's `%LOCALAPPDATA%\Microsoft\WinGet\Links` and `…\WinGet\Packages\Typst.Typst_*`, `~\scoop\shims` | the PATH, `/opt/homebrew/bin`, `/usr/local/bin`, `/opt/local/bin`, `~/.cargo/bin` |

A program started from the Finder gets a short PATH, so on macOS the PATH searched is the one the person's login shell
makes (`$SHELL -i -l -c`, asked once per run), followed by the program's own; the default places still matter there.
That PATH is also the one the installed TeX's programs run with.

biber and BibTeX are run as a terminal would find them: from a PATH folder ahead of the distribution's own when one has
them (a biber the person put there to replace one that won't start), else from the distribution's folder. When the
distribution was found outside the PATH, its own are always used.

What is found is used unless the switch on the Typesetting page of the settings is turned off (the setting
`dotany-academic-own` is then `off` in the program's `settings.json`); the switch is only there when something was
found. Only what they leave of the kit is downloaded (`engines::needed`): nothing with both, the engines' file without
the packages' file with TeX alone (the engines' file carries Typst), the whole kit with Typst alone. An installed TeX
sets LaTeX at once, while what is left of the kit comes down. Turned off later, the rest of the kit comes down then; a
file got later joins those already unpacked.

With an installed TeX (`engine/src/own.rs`), a LaTeX document is set by the engine it is written for: the one a
`% !TEX program = …` line at its top names; else LuaLaTeX for `luatexja` and `luacode`, pdfLaTeX for the CJK package,
XeLaTeX for `fontspec`, `xeCJK`, `ctex`, `unicode-math`, `polyglossia` or text beyond the Latin script (file names
don't count); else pdfLaTeX, which most journal and conference templates are written for. It uses the
distribution's own packages and fonts and never the network: MiKTeX runs with `--disable-installer`, so a missing
package stops the run instead of opening its installer. Nothing is put in front of the document but the preview's
uncompressed-PDF line, and EPS pictures are read as they are. The passes are made as Tectonic makes them: on the
first run and for a saved PDF until what TeX writes down settles, with BibTeX when the `.aux` names a database and
biber when TeX wrote a `.bcf`; after that one pass, with the bibliography program again only when what it reads
changed. TeX runs with `-file-line-error`, and its log is read into Tectonic's `error:`/`warning:` lines, so stops,
warnings and SyncTeX come back the same way. The `dotany-main.tex` copy for awkward main-file names, the ASCII
temporary folder for biber and biber's own unpacking folder on Windows apply here too.

On Windows, TeX Live's TeX writes the file names in the SyncTeX map in the system's ANSI code page (GBK on a Chinese
Windows) rather than UTF-8, and the map is read that way. TeX Live's BibTeX opens files by their names' bytes in that
code page while TeX writes the `.aux` in UTF-8, so it can't find a database named `参考文献.bib` or the `.aux` of a
chapter `\include`d from `章节/第一章`. When the `.aux` names such a file, BibTeX is run on a copy of it with ASCII names
only (`dotany-bibtex.aux`, with each chapter's `.aux` read in and each such database or style given as a copy
`dotany-bib-N.bib`), whose `.bbl` becomes the document's; the copies are removed afterwards.

A package file, font or program the distribution doesn't have is answered as `uninstalled`, with the program its
packages are installed with (`tlmgr`, or the MiKTeX Console). tlmgr installs a package by its name, not by a file's
(`tlmgr install ctex`, not `ctexart.cls`), so the package is named when the distribution says which: from the copy of
the repository's package list tlmgr keeps in `tlpkg/texlive.tlpdb.main.*` once it has been used, read without the
network. Without that copy the file is named. A Fandol font (what xeCJK and ctex fall back to when no Chinese font is
set) is answered as the `fandol` package rather than as a font missing from the system.

An installed Typst sets Typst documents in place of the kit's, the same way.

`DOTANY_ACADEMIC_INSTALLED=off` in the environment turns the looking off; under an automated test it is off unless the
variable is `on`.

## Building

From this folder, with Node.js and Rust stable (on Windows, the MSVC toolchain):

```powershell
npm ci
npx tauri build --no-bundle
```

The typesetting crate's tests need no window:

```powershell
cd engine
cargo test
```

## Where things are

- `src/main.js`: the page: one `createShell` call with this program's hooks (`@dotany/web/shell.js`), the CodeMirror
  editor, the format bar, the outline, and the pages drawn by [PDF.js](https://mozilla.github.io/pdf.js/).
- `src/backend.js`: this program's own commands, next to the family's in `@dotany/web/backend.js`.
- `src/texedit.js`, `src/texhelp.js`, `src/typst.js`, `src/commands.js`: what the editor does to LaTeX and Typst source
  (headings, the reference style, tables and pictures, completion).
- `src/bib.js`: BibTeX read and written, and references laid out for the page.
- `src/headings.js`: the paper's headings with their files, lines and numbers, for the outline.
- `src/job.js`: what the `dotany` command is told about a paper (`dotany info`): its headings and references.
- `src/synctex.js`: the SyncTeX map read, for going between a line and its place on a page.
- `src/latex2word.js`, `src/docxwrite.js`, `src/mathml2omml.js`: the Word copy, its formulas as Word equations. The
  page follows the source (paper, margins, line spacing, indent, running heads, roman front matter); footnotes are
  Word footnotes, and captions, formula numbers, cross-references and page numbers are Word fields.
- `src/wordtemplate.js`: a Word template (.docx or .dotx, such as a school's thesis template) for the Word copy, chosen
  in the save card: its styles (matched by name), theme, page, line grid and running heads take the place of the
  layout read from the paper.
- `src/pdflook.js`: what the typeset pages show of a class's own layout (its text block, running heads, page numbers,
  headings, circled footnote marks and, for biblatex, the reference list as set), for the Word copy of a document whose
  class sets them inside.
- `src/typeset.js`: a stand-in that sets the document with [LaTeX.js](https://latex.js.org) where no engine is there.
- `scripts/build.mjs`: the page's build, with PDF.js's worker, character maps and standard fonts copied beside it.
- `src/lang/`: the program's own words in other languages; the family's are in `shared/web/lang`.
- `src-tauri/src/app.rs`: the `Tool`, each window's paper (its folder, its main file, pictures not yet saved), and the
  opening, saving and typesetting commands. Also the two that reach outside: a DOI typed into `\cite{` looked up at
  doi.org as BibTeX, only when that choice is picked and Offline Mode is off, through the system's own `curl` (in
  Windows 10 and later and in macOS); and a saved PDF opened in DotAny PDF when that tool is installed beside this one. The Zotero commands ask the
  Zotero program on the same computer (below), and `watch_bibs` watches the project's `.bib` files for another program
  writing them.
- `engine/src/lib.rs`: a project's folder and the runs; `prepare.rs` and `logs.rs` as above.
- `engine/src/installed.rs`, `engine/src/own.rs`: the TeX and Typst found on the computer, and LaTeX set with them.
- `engine/src/engines.rs`: where the kit is, what of it is needed, and the setup a run uses.
- `engine/src/project.rs`: the paper's folder on disk, read on opening and written on saving.
- `engine/src/zotero.rs`: the addresses and answers of Zotero's local API, for citing from a Zotero library.
- `shared/rust` (`dotany-base`) and `shared/web` (`@dotany/web`) are everything else.
