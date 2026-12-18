# DotAny Books — EPUB, Comic & DjVu Reader

> Part of [DotAny](../README.md) · [Website & Live Demo](https://dotany.app/) · [Download](https://github.com/Waldsatte/DotAny/releases)

DotAny Books is a read-only e-book, comic, and DjVu viewer with paginated and continuous-scroll modes, footnote popups,
full-book search, bookmarks, and stable word-count page numbers. Because files are never modified, closing a window
never prompts to save. It is a [Tauri 2](https://tauri.app) app (`src/` plain JavaScript bundled with esbuild +
`src-tauri/` Rust backend) for Windows (WebView2) and Apple silicon macOS.

DotAny Books is licensed under **GPL-3.0-or-later** (`books/LICENSE`) due to bundled DjVu.js (GPL-2.0-or-later).

## Supported Formats

| Format | Extensions | Notes |
| :--- | :--- | :--- |
| EPUB | `.epub` | DRM-free only (IDPF/Adobe font obfuscation is supported) |
| FictionBook | `.fb2`, `.fbz`, `.fb2.zip` | Single XML or zipped FB2 |
| MOBI | `.mobi`, `.prc` | DRM-free PalmDOC and HUFF/CDIC; dual-format files load the embedded KF8 part |
| AZW3 (KF8) | `.azw3` | DRM-free KF8 with styling, images, TOC, links, and footnotes |
| Plain text | `.txt` | Automatic chapter splitting by headings; UTF-8, UTF-16 BOM, or GB18030 |
| Comics | `.cbz`, `.cbt`, `.cb7` | Image archives in ZIP, TAR, or 7z |
| DjVu | `.djvu`, `.djv` | On-demand per-page decoding; searchable when a text layer is present |

Formats are validated against magic bytes before reaching the frontend. Save As writes an exact byte-for-byte copy in
the original format. Not supported: KFX, AZW/AZW4, CBR/CBA, password-protected CBZ/CB7, and DRM-encrypted e-books.
`.txt` files open in Books on request (double-clicking `.txt` still belongs to DotAny Text).

## Features

- **Reading controls**: Paginated (single- or two-column CSS layout depending on window width) and continuous-scroll
  modes; click edges, arrow keys, Page Up/Down, `Space`/`Shift+Space`, scroll wheel, trackpad swipe, and `Home`/`End`
  navigation.
- **Typography & layout**: Serif/sans toggle, 5 font sizes, 3 line heights, 3 reading widths, and fit-page/fit-width for
  comics and DjVu scans. Changing layout preserves your current reading position.
- **Vertical text & right-to-left reading**: Chinese and Japanese books whose style sheets set `writing-mode:
  vertical-rl` (also `-epub-`/`-webkit-` spellings, the KF8 EXTH writing mode, or a spine with
  `page-progression-direction="rtl"`) are set vertically, with columns and page turns running right to left (keys,
  clicks, wheel, swipes, and the scrubber all follow). Ruby, tate-chu-yoko (`text-combine-upright`, and one- or
  two-digit numbers when the book marks none), upright text, and emphasis marks are kept. A per-book switch sets a CJK
  book across or down. Comics and scans can turn right to left (on by default when `ComicInfo.xml` says
  `<Manga>YesAndRightToLeft</Manga>`) and can show two pages side by side (cover alone; wide pictures alone; the first
  page on the right when reading right to left). Both choices are remembered with the book's position.
- **Navigation & tools**: Table of contents, inline footnote popups, full-book search (`Ctrl+F`) with Unicode folding
  and CSS Custom Highlight API highlights (or text-layer bounding boxes on DjVu), go-to-page (`Ctrl+G`), scrubber bar,
  bookmarks (`Ctrl+D`), and automatic position memory for the last 300 books (keyed by filename and size so moved files
  retain progress).

## Building

From this directory, with Node.js and stable Rust (MSVC toolchain on Windows):

```powershell
npm ci
npx tauri build --no-bundle
```

This runs `node scripts/build.mjs` (copying the frequency-split Noto Serif SC slices, DjVu.js, license notices, and
icons into `dist/` unless `DOTANY_NO_FONTS=1`) and produces `dotany-books.exe` in `release/` under `CARGO_TARGET_DIR`
(or `src-tauri/target`).

## Code Layout

- **Rust backend (`src-tauri/src/`)**:
  - `app.rs`: `TOOL` metadata, per-window book state, magic-byte validation (`judge`), and DRM rejection before content
    reaches the WebView.
  - `comics.rs`: unpacks `.cbt` (TAR) and `.cb7` (7z) into uncompressed in-memory ZIP streams for the frontend, with
    the archive's `ComicInfo.xml` (up to 1 MB) passed along.
- **Shared crate**: `dotany-base` (`../shared/rust`).
- **Frontend (`src/`)**:
  - `main.js`: reader shell, pagination/scroll engine, TOC, typography panel, search UI, page numbering, and bookmarks.
  - `readers.js`: HTML sanitizer and parsers (`readEpub`, `readFb2`, `readMobi`, `readTxt`, `readCbz`, `readDjvu`).
  - `direction.js`: writing direction and page order: CSS `writing-mode` and mark rules, the OPF spine's direction,
    `ComicInfo.xml`, picture sizes from header bytes, two-page spreads, and automatic tate-chu-yoko.
  - `kindle.js`: PalmDB, MOBI/EXTH, PalmDOC, HUFF/CDIC, INDX, and KF8 skeleton/fragment reassembly.
  - `find.js`: Unicode-folded incremental chapter search and highlight ranges.
  - `backend.js`, `lang/`, `styles.css`.
- **Assets**: `fonts/` (Noto Serif SC variable source, OFL license, and 11 frequency-split WOFF2 slices generated by
  `scripts/split-serif.py`), `vendor/djvujs/`.

## Architecture & Security Details

- **Frequency-split Noto Serif SC**: `scripts/split-serif.py` splits Noto Serif SC into 11 WOFF2 chunks (`fonts/serif/`)
  with `unicode-range` `@font-face` rules (slice 0: Latin/punctuation, slice 1: GB 2312 level 1, slice 2: level 2,
  slices 3–10: remaining code points). Only slices are bundled into `dotany-books.exe`, and only slices containing
  characters actually present in the open book are loaded before layout.
- **Stable page numbers**: Calculated purely from text length (~500 CJK characters or ~1,600 Latin characters per page,
  starting every chapter on a new page) using `caretRangeFromPoint` so page numbers stay invariant across font size,
  window width, and reading-mode changes.
- **DRM & archive safety**: Rejects encrypted MOBI/AZW3, EPUB `rights.xml`/`license.lcpl`, and non-font
  `encryption.xml` in Rust (with no decryption code linked in `zip`). Guards against ZIP bombs (max 1032:1 deflate
  ratio, max 8× file size capped between 256 MB and 2 GB, max 1 MB per MOBI/AZW3 text record, max 1 MB
  `encryption.xml`).
- **Strict HTML sanitization**: Allowlists semantic reading tags only, stripping `<script>`, `<style>`, `<link>`,
  `<iframe>`, `<form>`, `<svg>` (except extracting raster `<image>` tags), and all event/style attributes. Images
  render strictly via revocable `blob:` URLs under a locked-down CSP.

## Platform Notes (Windows & macOS)

- **Windows**: One process per book, frameless auto-hiding top bar (revealed at top/bottom edges), Snap Layouts
  manifest.
- **macOS**: Single process with one window per book, synchronized cross-window reading positions and bookmarks,
  persistent top bar in windowed mode (auto-hides in fullscreen), single-page trackpad swipe damping, and `⌘↑`/`⌘↓`
  start/end shortcuts.
