# DotAny Academic — LaTeX & Typst Editor (Tectonic, Typst, Word Export)

> Part of [DotAny](../README.md) · [Website & Live Demo](https://dotany.app/) · [Download](https://github.com/Waldsatte/DotAny/releases)

DotAny Academic is a side-by-side LaTeX and Typst editor for papers and theses with live PDF preview, SyncTeX
bi-directional navigation, project outline, Zotero citation lookup, and Word (`.docx`) export. LaTeX compiles with
[Tectonic](https://tectonic-typesetting.github.io) (XeTeX + BibTeX + [biber](https://github.com/plk/biber)) and Typst
with [Typst](https://typst.app); any pre-installed TeX distribution or Typst binary on the machine is detected and used
automatically (see below). It is a [Tauri 2](https://tauri.app) app combining a plain JavaScript frontend in `src/`
(esbuild), a Rust host in `src-tauri/`, and a standalone typesetting crate in `engine/`.

## Supported Formats

| Format | Opens | Saves As |
| :--- | :--- | :--- |
| LaTeX (`.tex`, `.ltx`) | Yes | LaTeX, Word (`.docx`), PDF |
| Typst (`.typ`) | Yes | Typst, PDF |
| BibTeX (`.bib`) | Yes | BibTeX |

## Project Loading & Saving

Opening any source file discovers its parent project (`engine/src/project.rs`): Academic walks up to three parent
directories searching for a `.tex`, `.ltx`, or `.typ` root that pulls the file in via `\input`, `\include`, `\subfile`,
`\import`, or Typst `#include`. It loads all build-relevant files in that directory tree (sources, `.bib`, classes/
styles, images, fonts, and embedded data/code inputs such as `.csv` tables for pgfplots or `\lstinputlisting` sources),
skipping hidden directories and `node_modules` (capped at 4,000 files and 6 directory levels). Text files decode as
UTF-8 with GB18030 fallback for legacy Chinese documents (preserving GB18030 on save and displaying the encoding in the
status bar). Standalone `.bib` files open as single-file projects; dropping a folder opens the whole project and
selects its main file.

Saving writes deterministically into the project folder: renames first, modified files atomically, then newly added
images. Save As into a new folder copies project images along. Deleting files from the outline moves them to the
Recycle Bin / Trash. All paths are strictly confined to the project root.

## Typesetting Pipeline

`engine/` (`dotany-academic-engine`) stages each window's project in an isolated temp directory for the lifetime of the
window. The frontend uploads only changed files (`stage_file` raw bytes) before triggering `typeset`. Auxiliary files
(`.aux`, `.toc`, `.bbl`) persist between runs so incremental builds usually need a single pass; if auxiliary state
changes, the engine signals `again` for a follow-up pass. If TeX aborts inside a corrupted auxiliary file (e.g. a
truncated `.aux` or mismatched `.bbl`), auxiliary files are cleared and the build retries once from scratch. Compiled
PDFs stream separately via `typeset_pdf`.

On Windows, when the default temp path contains non-ASCII characters (such as a Chinese username), Tectonic stages under
`%ProgramData%\DotAny\Academic` instead because bundled `biber` fails to open inputs under non-ASCII paths. Bundled
`biber` (a PAR-packed Perl executable) also extracts its runtime via `PAR_GLOBAL_TMPDIR` into a `biber/` subdirectory
under Academic's data folder (or `%ProgramData%\DotAny\Academic` for non-ASCII usernames) rather than `%TEMP%`, where
antivirus tools frequently block extracted `.exe` files with exit code 255. Main files containing non-ASCII characters
(`论文.tex`) or spaces (`main (1).tex`) compile via a sibling copy `dotany-main.tex`, mapping filenames back in logs and
SyncTeX.

Before a Tectonic LaTeX run (`engine/src/prepare.rs`):

- `\RequirePackage{dotany-xetex}` prepends onto line 1 (preserving line numbers). `engine/src/dotany-xetex.sty` routes
  EPS images to bitmap fallbacks, remaps pdfLaTeX Adobe-35 font packages (`times`, `mathptmx`, `helvet`, etc.) to XeTeX-
  compatible TeX Gyre equivalents, maps logical font names (`FandolSong`, `TeX Gyre Termes`, `Latin Modern Math`, etc.)
  to bundled TeX filenames that Tectonic resolves, and enables `minted` verbatim fallback (since Pygments is not run).
- On Windows, line 1 also defines the OS platform flag so `ctex` and similar classes pick system SimSun, SimHei, KaiTi,
  and FangSong over Fandol fonts.
- File-referenced fonts (`\setCJKmainfont{SIMSUN.TTC}`) search OS font directories after project folders.
- EPS figures (unsupported by XeTeX's driver) convert to PNG using embedded DOS EPS previews or bounding-box
  placeholders.
- Preview PDFs write uncompressed, roughly halving final-stage latency on image-heavy theses.

After each run, `engine/src/logs.rs` extracts structured errors (file, line, message), undefined reference, citation,
and label warnings, overfull hboxes, font substitutions, and missing glyphs. When offline, missing uncached packages report
immediately and subsequent runs skip network checks for 60 seconds; when DotAny's global Offline Mode
(`dotany_base::family::offline`) is enabled, all runs strictly stay cache-only (`Engine::set_without_network`).
Template-local style directories (such as `bst/`) are automatically added to search paths.

## Zotero Integration

Typing a citation (`\cite{`, natbib/biblatex commands, or Typst `@`) autocompletes matching items from your local
[Zotero](https://www.zotero.org) library alongside project `.bib` entries. Queries go to Zotero 7+'s local API at
`http://127.0.0.1:23119/api/` via the OS `curl` binary with proxies disabled — no traffic leaves the machine. Selecting
a result imports its BibTeX entry into the project `.bib` (pruned to citation-relevant fields, preserving Zotero's
Citation Key or Better BibTeX pinned key, or generating `AuthorYear`). Items already present by DOI, key, or title are
filtered out.

Zotero's local API must be enabled in Zotero (`Settings › Advanced › Allow other applications on this computer to
communicate with Zotero`). Before typing, the dropdown footer explains if the setting is off, Zotero is not running, or
an older Zotero (<7) is installed. Only your personal library is queried (not group libraries). Project `.bib` files
are also file-watched so external tools like Better BibTeX auto-export sync automatically whenever there are no unsaved
in-editor changes to that `.bib` file.

## Typesetting Kit & Engines

Engines do not ship inside the installer. On first launch, Academic downloads its typesetting kit (`src-tauri/src/kit.rs`)
into its data directory while [LaTeX.js](https://latex.js.org) renders an immediate live fallback preview. Kit layout
and discovery live in `engine/src/engines.rs` so the `dotany` CLI shares the exact same engines:

```text
engines/
  tectonic.exe
  typst.exe
  biber.exe       Invoked by Tectonic for biblatex bibliographies
  texmf/          Override packages searched before the TeX Live bundle
  kit.txt         Installed kit manifest
packages/         Tectonic package cache (pre-seeded with common thesis/journal packages)
```

`src-tauri/kit.json` specifies URLs, sizes, and SHA-256 digests; downloads reject any checksum mismatch and resume
automatically after interruption. In Offline Mode, kit downloads pause/stop with an explanation and resume once Offline
Mode is turned off. Each platform kit consists of two versioned, immutable `.tar.xz` archives: platform binaries built
from checksum-verified upstream releases (`scripts/make-kit.sh`) and a cross-platform package seed (Chinese thesis
classes, common journal templates, biblatex).

For local development, placing binaries in `engines/` beside the app or setting `DOTANY_ACADEMIC_ENGINES` bypasses kit
downloads; an optional `bundle.txt` there overrides the TeX Live `.ttb` bundle URL or local path.

Tectonic fetches additional LaTeX packages on demand from the `.ttb` bundle named on line 1 of `engines/bundle.txt`
(embedded at compile time) and caches them in `packages/`. Without `bundle.txt`, Tectonic falls back to TeX Live 2022
(too old for modern thesis classes such as `fduthesis`). Bundled `biber` must match the bundle's `biblatex` version
(2.20 for TeX Live 2025). Local bundle paths pass as `file:` URLs so Tectonic does not misparse Windows drive letters
like `C:\b.ttb` as URL schemes.

Known Tectonic 0.17 workarounds built into the engine:

- When building `.ttb` bundles on Windows with `tectonic -X bundle create`, normalize backslashes (`\`) to `/` in the
  bundle index and include lowercase aliases for mixed-case fonts (e.g. `libertinusmath-regular.otf` ->
  `LibertinusMath-Regular.otf` needed by `acmart`/`thuthesis`).
- Tectonic 0.17.0 panics when fetching a new package between weekly bundle checks
  ([tectonic#1410](https://github.com/tectonic-typesetting/tectonic/pull/1410)); the engine detects this panic, clears
  the cached check timestamp, and retries automatically.

## Using an Existing TeX Distribution or Typst

At startup, `engine/src/installed.rs` scans `PATH` and standard installer locations (without spawning binaries) for an
existing TeX distribution (a directory containing both `pdflatex` and `xelatex`) and Typst:

| Distribution | Windows | macOS |
| :--- | :--- | :--- |
| TeX Live | `C:\texlive\<year>\bin\windows` (`win32`/`win64` pre-2023), newest first | `/Library/TeX/texbin` (MacTeX), `/usr/local/texlive/<year>/bin/universal-darwin` |
| TinyTeX | `%APPDATA%\TinyTeX\bin\windows`; `%ProgramData%\TinyTeX\bin\windows` | `~/Library/TinyTeX/bin/...`, `~/.TinyTeX/bin/...` |
| MiKTeX | `%LOCALAPPDATA%\Programs\MiKTeX\miktex\bin\x64`, `%ProgramFiles%\MiKTeX\miktex\bin\x64` | `PATH`, `/usr/local/bin`, `/opt/homebrew/bin` |
| Typst | `PATH`, `~\.cargo\bin`, WinGet links/packages, `~\scoop\shims` | `PATH`, `/opt/homebrew/bin`, `/usr/local/bin`, `/opt/local/bin`, `~/.cargo/bin` |

On macOS, because Finder-launched apps inherit a minimal `PATH`, Academic resolves your login shell `PATH` once per
session (`$SHELL -i -l -c`) and prepends it ahead of the process `PATH`. When TeX is found on `PATH`, `biber` and
`bibtex` resolve from `PATH` order (honoring custom overrides); when discovered outside `PATH`, the distribution's own
binaries are used.

Detected local engines are active by default and can be toggled off under `Settings › Typesetting`
(`dotany-academic-own: "off"` in `settings.json`). `engines::needed` downloads only the missing parts of the kit (none
if both TeX and Typst are installed; engine archive only if TeX alone is installed; full kit if only Typst is
installed). Turning off local engines later downloads any remaining kit components seamlessly.

With an installed TeX distribution (`engine/src/own.rs`), the compiler is selected automatically: explicit
`% !TEX program = ...` magic comment first, then LuaLaTeX (`luatexja`/`luacode`), pdfLaTeX (`CJK`), XeLaTeX
(`fontspec`, `xeCJK`, `ctex`, `unicode-math`, `polyglossia`, or non-Latin body text), defaulting to pdfLaTeX. Runs use
only local packages and never hit the network (MiKTeX passes `--disable-installer`). Source files stay unmodified aside
from preview uncompressed-PDF settings, and native EPS works directly. Multi-pass builds, BibTeX/biber triggers,
`-file-line-error` parsing, `dotany-main.tex` aliasing, and non-ASCII temp handling all match the Tectonic workflow.

On Windows, TeX Live writes SyncTeX paths in the system ANSI code page (e.g., GBK on Chinese Windows) and BibTeX opens
paths using ANSI bytes while TeX writes UTF-8 `.aux` references — breaking files like `参考文献.bib` or `\include`d
chapters like `章节/第一章`. Academic reads SyncTeX in the system code page and runs BibTeX against temporary ASCII
aliases (`dotany-bibtex.aux`, `dotany-bib-N.bib`), moving the resulting `.bbl` back and cleaning up afterward.

Missing packages/fonts report as `uninstalled` with actionable install commands (`tlmgr` or MiKTeX Console). When
TeX Live's local `tlpkg/texlive.tlpdb.main.*` database exists, Academic maps filenames to exact package names offline
(e.g., `tlmgr install ctex` instead of `ctexart.cls`, and missing Fandol fonts to `fandol`).

Set `DOTANY_ACADEMIC_INSTALLED=off` to disable local engine discovery.

## Building

From this directory, with Node.js and stable Rust (MSVC toolchain on Windows):

```powershell
npm ci
npx tauri build --no-bundle
```

Run typesetting engine unit tests headless:

```powershell
cd engine
cargo test
```

## Project Structure

- `src/main.js`: Frontend shell (`createShell` via `@dotany/web/shell.js`), CodeMirror editor, formatting toolbar,
  outline, and [PDF.js](https://mozilla.github.io/pdf.js/) preview.
- `src/backend.js`: Academic IPC wrappers alongside `@dotany/web/backend.js`.
- `src/texedit.js`, `src/texhelp.js`, `src/typst.js`, `src/commands.js`: LaTeX/Typst editing helpers, citations,
  tables/figures, and autocompletion.
- `src/bib.js`: BibTeX parser/serializer and preview citation formatter.
- `src/headings.js`: Project heading outline with file, line, and numbering metadata.
- `src/job.js`: Headless `dotany info` metadata extraction (headings and references).
- `src/synctex.js`: SyncTeX parser for source <-> PDF jump synchronization.
- `src/latex2word.js`, `src/docxwrite.js`, `src/mathml2omml.js`: Native `.docx` exporter converting math to Word OMML
  equations, preserving page geometry, margins, spacing, running headers, Roman front matter, Word footnotes, and native
  Word fields for captions, equation numbers, cross-references, and page numbers.
- `src/wordtemplate.js`: Applies user-chosen `.docx`/`.dotx` Word templates (style mapping by name, theme, page setup,
  line grid, running headers) during export.
- `src/pdflook.js`: Inspects rendered PDF metrics (text block, headers, page numbers, heading styles, circled footnote
  markers, formatted biblatex lists) to guide Word export when classes define layout internally.
- `src/typeset.js`: [LaTeX.js](https://latex.js.org) fallback previewer while engines download.
- `scripts/build.mjs`: Frontend build script copying PDF.js worker, CMap, and standard font assets.
- `src/lang/`: Academic-specific translations (extending `shared/web/lang`).
- `src-tauri/src/app.rs`: Tool definition (`TOOL`), per-window project state, open/save/typeset commands, plus two
  opt-in external integrations: DOI-to-BibTeX lookup (only when explicitly triggered in `\cite{` and Offline Mode is
  off; the request itself is made by `engine/src/doi.rs`) and opening exported PDFs in sibling DotAny PDF. Also
  exposes local Zotero IPC commands (described above) and `watch_bibs` for live `.bib` file watching.
- `engine/src/`: `lib.rs` (project staging and build orchestration), `prepare.rs`, `logs.rs`, `installed.rs`, `own.rs`,
  `engines.rs`, `project.rs`, `zotero.rs`, `doi.rs` (DOI-to-BibTeX lookup at `doi.org` through the system's `curl`).
- `shared/rust` (`dotany-base`) and `shared/web` (`@dotany/web`): Shared platform and UI layer.
