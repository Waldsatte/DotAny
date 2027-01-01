# DotAny Text — Word, Markdown, Code & Large Log Editor

> Part of [DotAny](../README.md) · [Website & Live Demo](https://dotany.app/) · [Download](https://github.com/Waldsatte/DotAny/releases)

DotAny Text edits plain text, Markdown, Word (`.docx`), source code, and multi-hundred-megabyte logs while preserving
untouched markup, formatting, encodings, and line endings. It is a [Tauri 2](https://tauri.app) app using ProseMirror
and CodeMirror in `src/` (plain JavaScript bundled with esbuild) and a Rust backend in `src-tauri/` running on Windows
(WebView2) and Apple silicon macOS. A single process manages all open windows.

## Supported Formats

The active editor mode is chosen automatically by file extension and size; encoding and line endings are detected from
file bytes. Binary files containing NUL bytes (other than UTF-16) are rejected with an error notice.

| Format | View Mode | Saves As |
| :--- | :--- | :--- |
| Word (`.docx`) | Rich article view (optional A4 page view) | `.docx`, `.md`, `.txt`, `.pdf` |
| Word 97–2003 (`.doc`), RTF, OpenDocument (`.odt`) | Read-only article view | `.docx`, `.md`, `.txt`, `.pdf` |
| Markdown (`.md`, `.markdown`) | Rich article view (when fully representable) or code view | `.md`, `.docx`, `.txt`, `.pdf` (or `.md`, `.docx` in code view) |
| Plain text (`.txt`) | Rich article view (one paragraph per line) | `.txt`, `.md`, `.docx`, `.pdf` |
| Code, config & subtitles (JSON, YAML, TOML, INI, XML, HTML, CSS, JS, TS, Python, Java, C/C++, Go, Rust, Shell, LaTeX, BibTeX, SRT, VTT, SVG, etc.) | Code view | Same format (plus `.pdf` print export) |
| `.log` and any file > 20 MB | Virtualized read-only log viewer (any size) | Byte-for-byte copy |
| DOS text art (`.nfo`, `.diz`, `.ans`) | Read-only CP437 / ANSI art view | UTF-8 `.txt` (plain text) |

Markdown and `.txt` files exceeding 400,000 characters or 8,000 lines open in code view. Text files open editable when
UTF-8, UTF-16 with BOM, or confidently detected GBK/GB18030/Big5/Shift_JIS/EUC-KR; uncertain encodings open read-only
with a manual encoding selector.

## Features

- **Rich document editing (Word & Markdown)**: Headings, bold/italic, lists, interactive Markdown task lists, fenced
  code blocks with copy buttons, tables, images (written beside Markdown files on save), heading outline sidebar,
  find & replace across formatting, word count, and optional A4 page layout for Word.
- **Markdown to Word**: Save As → Word sets any note, including one the code view shows: headings, lists, tasks, tables,
  quotes and callouts, code, LaTeX math as Word equations, footnotes, highlights, `[[links]]`, and pictures and embedded
  notes found anywhere in the note's Obsidian vault. Properties and `%%comments%%` are left out; anything not recognized
  stays as it is written.
- **Markdown reading mode**: Top bar → Reading Mode (`Ctrl+E`, `Esc` to return) shows any Markdown file read-only,
  including ones that open in the code view: CommonMark and GitHub's extensions (tables, task lists, alerts, footnotes,
  strikethrough, bare links), math, `<details>` and other harmless HTML, pictures beside the file. Web links ask before
  opening in the browser, links to other files open them in a new window, and the scroll position carries over both ways.
- **Full Word (`.docx`) features**: Underline, strikethrough, superscript/subscript, highlight, system fonts, point
  sizes (with Chinese size labels such as 五号/小四 in Chinese UI), alignment, line spacing, inline & display math
  equations (`Alt+=`, MathML copy for Word), hyperlinks (`Ctrl+K`), footnotes (`Ctrl+Alt+F`), headers/footers with page
  numbers, table of contents, table borders & shading (including one-click three-line academic tables), comments,
  tracked changes (recording edits, accepting/rejecting per paragraph or document-wide), and ChemDraw structure
  round-trip editing via DotAny Molecule (Windows).
- **Code & data editing**: Line numbers, syntax highlighting, code folding, regex find & replace, go-to-line, indent
  and wrap toggles, column selection, JSON formatting/outline/error markers, and LaTeX section outline.
- **Large log viewer**: Background line indexing, live tailing for growing logs, level filters (all/warning/error), and
  whole-file search across 500 MB+ files.
- **Workspace controls**: Encoding and line-ending (`LF`/`CRLF`) selectors, auto-save toggle (off by default), multi-window
  support, `Ctrl+Scroll` / `Ctrl+=`/`-`/`0` zoom persistence, printing, PDF export, and `--new` / `--new=<ext>` startup
  flags.

## Building

From this directory, with Node.js and stable Rust (MSVC toolchain on Windows):

```powershell
npm ci
npx tauri build --no-bundle
```

This runs `node scripts/build.mjs` (bundling JetBrains Mono and Unscii fonts unless `DOTANY_NO_FONTS=1`, plus
`src/notices.generated.js` via `scripts/notices.mjs`) and produces `dotany-text.exe` under `CARGO_TARGET_DIR` (or
`src-tauri/target`). Use `npx tauri dev` for live debug builds.

## Code Layout

- **Rust backend (`src-tauri/src/`)**:
  - `app.rs`: `TOOL` metadata, multi-window document table, IPC commands, pasted-image helpers, and PDF export.
  - `encoding.rs`: encoding detection, validation, and round-trip checks.
  - `document.rs`: in-memory document state and mixed line-ending preservation.
  - `long.rs`: virtualized log indexing, tailing, filtering, and search.
  - `art.rs`: CP437 table and SAUCE/Ctrl-Z handling for DOS text art.
  - `metafile.rs`: Windows GDI EMF/WMF rendering for embedded Word objects.
  - `structures.rs`: Windows hand-off IPC with DotAny Molecule for embedded ChemDraw objects.
- **Shared crates**:
  - `dotany-words` (`../shared/words`): `.docx` surgical XML reader/writer (`docx/` including `math.rs`, `notes.rs`,
    `margins.rs`, `revisions.rs`, `object.rs`, `package.rs`, `xml.rs`) and `.doc`/`.rtf`/`.odt` importers (`import/`).
  - `dotany-base` (`../shared/rust`): window management, atomic saves, watchers, fonts, and platform layer.
- **Frontend (`src/`)**:
  - `main.js`, `files.js`, `shell.js`, `save-as.js`, `formats.js`, `backend.js`, `schema.js`, `i18n.js`, `lang/`.
  - Views: `doc-editor.js` (ProseMirror), `code-mode.js` + `latex.js` (CodeMirror), `long-scroll.js`, `art-view.js` +
    `ansi.js`, `reading.js` (Markdown reading mode, drawn by `md-read.js`).
  - Word/Markdown modules: `markdown.js`, `docx-view.js`, `equation.js`, `equations.js`, `notes.js`, `fonts.js`,
    `doc-font.js` (the font new Word documents are made in), `author-row.js` (the name comments are signed with),
    `heavier.js` (bold in fonts without a bold face), `margins.js`, `toc.js`, `table-format.js`, `changes.js`, `track.js`,
    `structures.js`, `doc-find.js`, `doc-edit.js`, `clip-menu.js`,
    `edit-job.js` (for headless `dotany edit` CLI jobs).

## Implementation Details & Guarantees

- **Surgical preservation (Word & Markdown)**: Every top-level Word XML block and Markdown block stores its original
  source slice. Saving rewrites only modified blocks and copies untouched ZIP entries without recompression.
  Unsupported Word elements (text boxes, multi-paragraph fields, endnotes, complex tracked changes) render locked and
  remain byte-for-byte intact.
- **Mixed line endings & strict encodings**: Files open editable only if decoding round-trips losslessly. Saving in an
  encoding that cannot represent a character fails explicitly and lists the offending characters without substitution.
  Mixed `LF`/`CRLF` files retain each unchanged line's original ending unless explicitly converted.
- **Virtualized logs**: Indexes 1 byte offset per 1,024 lines (~80 KB for 10M lines / 500 MB) and streams only visible
  lines; lines >64 KB are truncated visually without modifying disk content.
- **Pasted images & UNC protection**: Markdown blocks remote UNC/device image paths (`\\host\share`, `\\.\`) unless the
  document itself was opened from that exact network share, preventing unintended SMB credential leaks. Reading mode
  follows the same rule, never fetches web pictures, and keeps only an allowlist of HTML elements and attributes (no
  scripts, styles, frames or event handlers; links go through the app, not the page). Pasting rich
  content resolves local clipboard files (`paste_picture`) and fetches pasted `https://` images once (`fetch_picture`
  via `dotany_base::net`, disabled in Offline Mode) so images embed inside saved documents.
- **Embedded ChemDraw structures (Windows)**: Double-clicking a `ChemDraw.Document.*` OLE object (or using **Insert
  Structure…**) writes a temporary hand-off directory under `%TEMP%\DotAny Structures\` and opens it in sibling
  DotAny Molecule; saving writes updated CDX, PNG preview, and point dimensions back into the `.docx` OLE storage.
  Stale hand-off folders older than 7 days are cleaned automatically.
- **Legacy imports (`.doc`, `.rtf`, `.odt`)**: Parsed read-only via magic-byte detection (`cfb` for Word 97–2003
  piece tables; codepage/list parsing for RTF; `content.xml`/`styles.xml` for ODT). Unsupported elements (footnotes,
  comments, shapes, equations, nested tables, headers/footers) trigger a clear notice before Save As to `.docx`.
- **Atomic saves**: Writes to a temporary file in the destination folder, flushes, and swaps atomically while
  preserving attributes, permissions, symlinks, and creation dates.

## Platform Notes (Windows & macOS)

- **Windows**: Single multi-window process, frameless custom title bar, Snap Layouts manifest, GDI rendering for
  EMF/WMF previews, and Molecule ChemDraw integration. PDF export uses WebView2 `PrintToPdf` on A4 (25 mm / 20 mm
  margins).
- **macOS**: Single process with cascaded document windows, `⌥⌘F` for Find & Replace (`⌘H` hides the app), `⌘↑`/`⌘↓`
  for Home/End in the log viewer, native WKWebView PDF printing, and `F_FULLFSYNC` atomic saves preserving Finder tags
  and extended attributes.
