# dotany

`dotany` is the headless CLI and stdio MCP server for the DotAny suite. It reads, renders, converts, and edits files
using DotAny's engines without opening an application window. On Windows it is installed to `bin\dotany.exe` inside the
DotAny installation folder (added to the user's `PATH`); on macOS it lives at `DotAny.app/Contents/Helpers/dotany`.

```text
dotany read report.docx                     extract Markdown, including comments and tracked changes
dotany read paper.pdf --pages 1-3           extract text from pages 1 to 3
dotany info photo.jpg                       print dimensions, format, and EXIF metadata as JSON
dotany look slides.pptx --pages 2           render slide 2 as PNG and print its path
dotany convert notes.md --to pdf            save notes.pdf alongside notes.md
dotany convert scan.pdf --delete-pages 2,5  save a copy of scan.pdf without pages 2 and 5
dotany merge cover.pdf body.pdf             merge PDFs into a new file beside cover.pdf
dotany edit contract.pdf --find Alice --replace Bob
                                            replace every "Alice" with "Bob" in place
dotany edit budget.xlsx --set B3=1200       update cell B3 while preserving styles and charts
dotany extract photos.zip                   extract into a new folder beside photos.zip
dotany compress a.docx b.xlsx --to zip      create an archive beside a.docx
dotany cite 10.1038/nature14539             fetch BibTeX from local Zotero or doi.org
dotany mcp                                  start the MCP server over stdio
```

Run `dotany --help` for the command summary, or `dotany <command> --help` for full options and examples.

## Behavior

- **`edit` modifies files in place** and saves them in their original format using the same engine as the corresponding
  GUI tool. The edited output is written into a hidden staging directory beside the source file; the original is then
  moved to the Recycle Bin (Trash on macOS) and replaced by the new file. On volumes without a Recycle Bin/Trash (such
  as network shares, bins set to delete immediately, or files exceeding the bin size limit), nothing is modified. No
  file is written when there are no changes, and unmatched search strings are reported. Read-only legacy formats
  (`.doc`, `.rtf`, `.odt`, `.xls`, `.pptm`, `.avi`, etc.) must be converted first.
- **All other commands are non-destructive.** Outputs are created as new files alongside the originals using the next
  available filename (for example, `report (2).pdf`); existing files are never overwritten.
- **Explicit file paths only.** Only the specified files are read; there is no directory listing or disk search command.
- **Local execution & network boundaries.** All commands run locally except two optional academic workflows:
  typesetting with Academic's built-in engine fetches uncached LaTeX packages on demand (local TeX installations never
  access the network; Typst fetches external `@preview` packages unless cached), and `cite` queries `doi.org` when a
  DOI is not found in local Zotero (sending only the DOI). When DotAny's Offline Mode (`dotany-offline` in shared
  `settings.json`) is enabled, all external requests are disabled: typesetting uses cached packages only and `cite`
  queries local Zotero only.
- **Passwords** are used only when explicitly passed via `--password`. A password-protected Word, Excel, or
  PowerPoint file is read from a decrypted copy in a temporary folder; `edit` writes the result encrypted again with
  the same password.

## Output Format & Exit Codes

- Text output is Markdown, structured metadata and tables are JSON, and rendered views are PNG. Repeated runs on the
  same input are deterministic.
- `look` writes rendered PNGs to `%TEMP%\DotAny\look\<file>-<hash>` (macOS: `$TMPDIR/DotAny/look/...`) and prints one
  path per line. Over MCP, rendered PNGs are also returned as inline image content.
- Long inputs are paginated with a trailing continuation hint:
  - PDFs and presentations: `--pages` (20 per batch)
  - Books: `--chapters` (3 per batch)
  - Word and plain text: `--part` (~60,000 characters)
  - Spreadsheets: `--rows` (500 per sheet)
- Converting `.xlsm` to `.xlsx` uses DotAny Sheets' Save As path, preserving styles, charts, and pivot tables while
  stripping macros. Other legacy workbooks convert cell by cell through `dotany-convert`.
- Formula cells serialize as `{"formula": "=SUM(A1:A3)", "value": 6}`. `.xlsb` files and certain legacy `.xls` cells
  cannot expose reliable formulas and return cached values only (noted in the output).
- Errors are written to stderr as `dotany: <file>: <reason and next step>`.
- Exit codes:
  - `0`: all inputs succeeded
  - `1`: at least one input failed (other inputs were still processed)
  - `2`: invalid CLI usage or arguments

## Architecture

Command definitions live in a single source of truth in `src/spec.rs` (names, flags, descriptions, and examples). The
argument parser (`src/args.rs`), `--help` formatter (`src/help.rs`), and MCP tool schema (`src/mcp.rs`) are all derived
from it. `src/verbs.rs` routes each command by file extension (`src/kind.rs`) to the handler module under `src/fam/`.

Work delegates directly to DotAny's engines:

- **In-process Rust engines** (no GUI required):
  - `shared/convert`: Word, Markdown, and text reading/conversion, images, spreadsheets, audio formats, and 3D models
  - `shared/unpack`: archive listing and single-entry extraction
  - `academic/engine`: LaTeX/Typst typesetting and local Zotero API lookup
  - DotAny Video's MP4 and Matroska container modules (compiled from `video/src-tauri/src`): track/subtitle inspection,
    lossless keyframe trimming, and title/cover editing, plus OS frame decoding via Media Foundation (Windows) and
    AVFoundation (macOS)
- **Headless GUI jobs** (`src/job.rs`) for capabilities implemented in a tool's frontend (PDF rendering/editing, Slides,
  Word/Sheets editing, image annotations, Books, 3D rendering, Molecule, audio editing, and archive packing). The CLI
  launches `dotany-<tool> --dotany-job=<job.json>` with no visible window, no recent-file entries, and a watchdog
  timeout. The tool writes `result.json` and output files to a temporary directory according to
  `shared/rust/src/jobfile.rs` and `shared/web/job.js`.

Tool binaries are resolved beside `dotany`, in its parent directory, or in the sibling `.app` bundles on macOS. Set
`DOTANY_TOOLS` to override the lookup directory during development.

`src/edit.rs` normalizes `edit` flags across file types and summarizes applied changes and unmatched terms.
`src/place.rs` manages non-destructive output naming and safe in-place replacement (writing to a hidden temp file first
and moving the original to the Recycle Bin/Trash before renaming).

## Building

```bash
cargo check --manifest-path cli/Cargo.toml
cargo test --manifest-path cli/Cargo.toml
cargo build --release --manifest-path cli/Cargo.toml
```

Release binaries are built by `.github/scripts/build-programs.sh` on Windows (packaged from
`cargo-target-cli/release/dotany.exe`) and `shared/scripts/mac-release.mjs` on macOS (bundled inside `DotAny.app`).
Writing MP3 files requires `libmp3lame.dll` beside `dotany.exe` on Windows (placed in `bin\` by the installer).

## MCP Configuration

Configure stdio-compatible MCP clients as follows (Windows example):

```json
{
  "mcpServers": {
    "dotany": {
      "command": "C:\\Users\\<username>\\AppData\\Local\\Programs\\DotAny\\bin\\dotany.exe",
      "args": ["mcp"]
    }
  }
}
```

On macOS, point `command` to `/Applications/DotAny/DotAny.app/Contents/Helpers/dotany`.
