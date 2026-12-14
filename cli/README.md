# dotany

`dotany` reads, renders, and converts files locally using DotAny's engines. Scripts and harnesses use it as a CLI,
and MCP clients use it as an MCP server. It is a single program without a window. On Windows it is installed as
`bin\dotany.exe` in the DotAny folder, and that folder is on the user's `PATH`. On macOS it is
`DotAny.app/Contents/Helpers/dotany`.

```text
dotany read report.docx                     the report as Markdown, including comments and tracked changes
dotany read paper.pdf --pages 1-3           text from the first three pages
dotany info photo.jpg                       dimensions, format, and EXIF metadata as JSON
dotany look slides.pptx --pages 2           the second slide as a PNG image; prints its path
dotany convert notes.md --to pdf            notes.pdf alongside notes.md
dotany convert scan.pdf --delete-pages 2,5  a copy of scan.pdf without pages 2 and 5
dotany merge cover.pdf body.pdf             one merged PDF, beside the first
dotany extract photos.zip                   a new folder beside the archive
dotany compress a.docx b.xlsx --to zip      one archive, beside the first file
dotany cite 10.1038/nature14539             BibTeX from the local Zotero library
dotany mcp                                  an MCP server over stdio
```

`dotany --help` lists every command, and `dotany <command> --help` explains one command with examples.

## Behavior

- Originals are never opened for writing. Every output is a new file beside the original, named after it. When that
  name is taken, the next free one is used (`report (2).pdf`), the same way the hub's converter does. Existing files
  are never overwritten.
- Only the files specified are read. There is no command to list a folder or search a disk.
- Everything runs offline.
- A password is used only when one is given with `--password`.

## Output

- Text is Markdown, data is JSON, and images are PNG. The same file and the same command always give the same output.
- `look` saves its images in `%TEMP%\DotAny\look\<file>-<hash>` (on macOS, `$TMPDIR/DotAny/look/…`) and prints one
  path per line. Over MCP the images are also returned as image content.
- Long files come a part at a time, and the output ends with a line saying how to get the next part:
  - PDFs and slides by `--pages` (20 at a time);
  - books by `--chapters` (3);
  - Word and plain text by `--part` (about 60,000 characters);
  - workbooks by `--rows` (500 per sheet).
- In a workbook, a formula cell is `{"formula": "=SUM(A1:A3)", "value": 6}`. XLSB files store no formulas a reader can
  rely on, so they give values only. So do some cells of old XLS files. The output says when this is the case.
- Errors go to standard error as `dotany: <file>: <what happened and what to do>`.
- Exit codes:
  - 0: everything was done;
  - 1: at least one file couldn't be done (the others still were);
  - 2: the command itself was wrong.

## How it works

The table of commands lives in `src/spec.rs`. It holds every name, parameter, description and example. The parser
(`src/args.rs`), `--help` (`src/help.rs`) and the MCP tool list (`src/mcp.rs`) are all built from it, so nothing is
written twice. `src/verbs.rs` sends each command to the kind of file it got (`src/kind.rs`, by extension) and to the
module for that kind in `src/fam/`.

The work itself is always the tools' own:

- **Work that has no window** runs in this program, through the crates the tools are built from:
  - `shared/convert`, the hub's converter: Word, Markdown and text reading and conversion, pictures, sheets, sound
    formats, 3D formats;
  - `shared/unpack`: archive listings and single entries;
  - `academic/engine`: typesetting and the Zotero library;
  - DotAny Video's own MP4 and Matroska readers (built in from `video/src-tauri/src`): a video's tracks and
    subtitles; Media Foundation (Windows) and AVFoundation (macOS) for what only decoding tells, and frames, decoded
    by the system only.
- **Work that lives in a tool's page** runs in the tool itself, started on a job (`src/job.rs`). Examples are PDF
  pages and edits, slides, books, 3D views, molecules, audio edits, and packing archives. The tool runs as
  `dotany-<tool> --dotany-job=<job.json>`: its window is never shown, it adds nothing to recent files, and a watchdog
  ends it if it runs too long. It does what `job.json` asks and writes `result.json` and its files into a temporary
  folder. This program then reads that folder and keeps what it asked for. The job file's format is
  `shared/rust/src/jobfile.rs`, and the page side is `shared/web/job.js`.

The tools are found next to this program, in the folder above it, or in the DotAny folder of `.app`s on macOS.
`DOTANY_TOOLS` names another folder, which is useful when running from a build.

`src/place.rs` places what is made beside the original. It writes into a hidden temporary file beside it first, then
gives the result its name, so a half-made file never shows under a real name.

## Building

```bash
cargo check --manifest-path cli/Cargo.toml
cargo test --manifest-path cli/Cargo.toml
cargo build --release --manifest-path cli/Cargo.toml
```

Release builds come from `.github/scripts/build-programs.sh` (Windows; the installer's payload takes
`cargo-target-cli/release/dotany.exe`) and from `shared/scripts/mac-release.mjs` (macOS, inside DotAny.app). The
program needs `libmp3lame.dll` beside it to write MP3. The installer puts a copy in `bin`.

## Using it as an MCP server

MCP clients that start servers themselves take this setting:

```json
{ "mcpServers": { "dotany": { "command": "C:\\Users\\<you>\\AppData\\Local\\Programs\\DotAny\\bin\\dotany.exe", "args": ["mcp"] } } }
```
