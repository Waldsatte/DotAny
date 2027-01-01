# DotAny PDF — Offline PDF Reader & Editor (Tauri + Rust + PDF.js)

> Part of [DotAny](../README.md) · [Website & Live Demo](https://dotany.app/) · [Download](https://github.com/Waldsatte/DotAny/releases)

DotAny PDF reads, annotates, edits text in place, redacts, numbers, and reorganizes PDF files without modifying the
original file until you save. It is a [Tauri 2](https://tauri.app) app combining a plain JavaScript frontend in `src/`
([PDF.js](https://mozilla.github.io/pdf.js/), bundled with esbuild) and a Rust backend in `src-tauri/` (`lopdf`) for
Windows (WebView2) and Apple silicon macOS.

## Supported Formats

| Format | Opens | Saves As |
| :--- | :--- | :--- |
| PDF (including password-protected files) | Yes | PDF, Word (`.docx`), PNG or JPG (current page) |
| JPG, PNG | Inserted as pages from Edit Pages view | Inside the saved PDF |

Encrypted files prompt for a password and re-prompt on mismatch. Embedded JPEG 2000 images decode via OpenJPEG inside
the PDF.js worker; HTJ2K (JPEG 2000 Part 15) is intentionally rejected by `src/jpx-guard.js` so remaining page content
still renders safely. Embedded PDF JavaScript never executes, external links require explicit confirmation (`http` and
`https` only), and XFA forms are not rendered.

## Features

- **Reading & navigation**: One page below the other or two side by side (optionally with the cover alone in the first
  row), zoom, page jump, table of contents (nested bookmarks fold and unfold, starting as the file lists them, and
  follow the page being read; entries folded by hand stay folded; the pages move over for it unless that is turned off
  in Settings), full-text find that lists every match, `Page Up` / `Page Down` page turning, `Space` / `Shift+Space` viewport scrolling,
  a scroll bar that thickens under the pointer and shows the page number while dragged, document info (including full
  font embedding/installation status), print dialog, and automatic last-page resume.
- **Annotations & signing**: Form filling; text highlighting, underlining, and strikethrough in four preset colors or
  any custom one, saved as standard `Highlight`, `Underline`, and `StrikeOut` annotations;
  pressure/velocity-sensitive freehand ink pen (with stroke smoothing, tapered tips, stroke eraser, and Clear All
  Drawings), text notes using any installed system font (subset embedded on save, respecting font embedding
  permissions), rectangles with an outline, a fill, or both (`Shift` keeps them square; corners and sides resize them),
  and drawn or image signatures. A click on a stroke, note, rectangle, or signature, with no tool or with Edit in hand,
  selects it to move, recolor, rewrite, or delete. A filled rectangle only covers what is under it: the text stays in
  the file, unlike a redaction.
- **Page numbers**: Six positions, four formats, any size and first number, with the option to leave the first page out.
  They follow the pages as these are turned, moved, or deleted, and can be changed or removed after the file is
  reopened.
- **In-place paragraph editing**: Click any detected paragraph to edit text directly while preserving font matching,
  size, color, spacing, alignment, and searchability/copyability. Multi-line paragraphs preserve width; standalone
  single lines (headings, labels, table cells) expand rightward to the page margin before wrapping.
- **Permanent redaction & snapshots**: Permanently redact regions in black, white, gray, red, blue, green, or custom
  colors (with eyedropper sampling). Capture any rectangular region with annotations as a clipboard image or PNG at
  300+ DPI.
- **Page & bookmark management**: Rotate the page being read or every page from the bottom bar; rotate, delete,
  drag-reorder, extract, insert blank pages, and append pages from other PDFs or JPG/PNG images. Create, rename,
  drag-reorder, delete, and nest/unnest bookmarks (`Tab` / `Shift+Tab`), including creating bookmarks from selected
  headings. Full undo/redo across all operations.
- **Compression, passwords & permissions**: Save at original quality or recompress embedded images at two JPEG quality
  levels. Save As can add, change, or remove the open password (new passwords use AES-256, security handler revision
  6); doing so needs the file opened with its password, and a file with permission restrictions needs its permissions
  password first, after which the restrictions are kept. PDF permission restrictions (no editing, copying, or
  printing) disable matching tools and exports unless unlocked with the permissions password. Passwords and restrictions are
  never bypassed.
- **Not implemented**: OCR, digital certificate signatures, and XFA forms.

## Building

From this directory, with Node.js and stable Rust (MSVC toolchain on Windows):

```powershell
npm ci
npx tauri build --no-bundle
```

This runs `node scripts/build.mjs` (copying the PDF.js worker with the HTJ2K guard and the quicker page lookup, CMaps,
standard fonts, and OpenJPEG/Carlito licenses; generating `src/icons.js` and `src/notices.generated.js`) and builds
`dotany-pdf.exe` in `release/` under `CARGO_TARGET_DIR` (or `src-tauri/target`).

## Code Layout

- **Rust backend (`src-tauri/src/`)**:
  - `app.rs`: `TOOL` metadata, per-window document/asset state, and IPC commands.
  - `save.rs`: PDF serialization with [lopdf](https://crates.io/crates/lopdf) from the frontend's save plan.
  - `outline.rs`: PDF outline/bookmark writer.
  - `textcut.rs`, `restyle.rs`, `embed.rs`: removes original paragraph text operators, extracts original style/rules,
    and embeds subsetted replacement fonts with `ToUnicode` maps (resolving installed fonts via `dotany-base`'s
    `sysfonts`/`fontnames`).
  - `shrink.rs`: image recompression levels. `docx.rs`: `.docx` export writer. `geom.rs`: PDF transform matrices.
- **Frontend (`src/`)**:
  - `main.js`: viewer, editing tools, search, bookmarks, Edit Pages view, save plan builder, and headless `dotany` CLI
    jobs.
  - `bookmarks.js`, `jobs.js`, `backend.js`, `paragraphs.js`, `links.js`, `pictures.js`, `region.js`, `ink.js`,
    `highlight.js`, `own-marks.js`, `saved-marks.js`, `scroll-bar.js`, `spread.js`, `find.js`, `jpx-guard.js`,
    `flat-pages.js`, `page-pick.js`, `boxes.js` (rectangles), `numbers.js` (what each page's number says and where it
    stands), `ask.js` (the question before a redaction is saved), `lang/`.
- **Shared dependencies**: `dotany-base` (`../shared/rust`) and `@dotany/web` (`../shared/web`).

## Architecture & Implementation Details

- **PDF.js reads/renders; Rust writes**: All annotations, redactions, form values, and paragraph edits live in page
  coordinates on a unified undo stack. On save, the frontend submits a declarative plan (page sources, rotations,
  overlays, form values, compression level, and bookmark tree) to Rust.
- **Incremental vs. full rewrite**: Unchanged saves at original quality copy source bytes verbatim. In-place edits on
  original pages with a valid xref table write an incremental PDF update preserving untouched bytes; page reordering,
  deletion, or compression writes a clean rewritten PDF. Encrypted inputs re-encrypt with the same settings; a new,
  changed, or removed open password always writes a rewritten file. Bookmarks are written only when edited, each
  entry's `/Count` sign following whether it is shown folded.
- **Saving in place**: Save (`Ctrl+S`) writes the open file itself at its own quality; Save As writes another one. A new
  redaction is confirmed once before it is saved over the original.
- **Marks saved earlier**: Highlights, underlines, strikethroughs, pen strokes, rectangles, and text notes carry a `/NM`
  name when saved. On opening, `src/own-marks.js` (built into PDF.js's worker) recognizes them and `src/saved-marks.js`
  turns them back into editable marks; saving removes from the page only those that were changed or deleted. A note
  whose font isn't installed on this computer keeps its look in the file until it is changed. Annotations from other
  programs, and marks another program has changed, replied to, or locked, stay as they are in the file.
- **Page numbers in the file**: Each number is a content stream of its own, marked as a pagination artifact, and the
  catalog keeps how they were set. On opening, Rust takes these streams off and hands the settings to the window, which
  draws the numbers itself; a save with nothing changed returns the original bytes. Numbers other programs made are part
  of their pages and are left alone. In a file that needs a password this happens once the password
  is typed, and the file stays encrypted.
- **Paragraph detection**: Groups text items by font size, horizontal overlap, line spacing, column gaps, and table
  rules (keeping table cells distinct and preserving first-line indents). While editing, live preview matches saved
  output.
- **Irreversible redaction**: Redacted pages are rasterized whole at 200 DPI with covered areas filled in the selected
  redaction color, replacing the page content stream, annotations, form fields, and document structure tree tags so no
  underlying text remains.
- **Canvas memory management**: Keeps full canvases only for pages near the viewport (~16M pixel budget) and releases
  distant canvases to lightweight thumbnails. Base canvases cap at 4 device pixels/pt; deeper zoom renders a
  viewport-sized high-DPI overlay after scrolling stops.
- **Files of thousands of pages**: Zooming, changing the layout, and opening a panel lay the pages out once, then move
  only the ones in view there with a transform animation. Pages far from the view skip layout and painting
  (`content-visibility`), and form fields and links are read a few pages at a time, visible pages first. Where a file
  lists all its pages in one page-tree node, `src/flat-pages.js` reads that list once instead of walking it again for
  every page.
- **Words over the pages**: The selectable text layer of a page near the viewport is built once scrolling stops, since a
  scan's recognized text can be one element per character.
- **Search**: Reads each page's text from PDF.js without building the page, from the current page to the end and on from
  the start, and lists every match (its surrounding words and page) as it goes; only the rows in view exist. Case, line
  breaks, and the gaps recognized text has between Chinese characters are ignored (`src/find.js`). Where a match stands
  on the page is worked out when that page's text layer is there.
- **Word export**: Extracts paragraphs in reading order with size, weight, and color, locating embedded images via the
  PDF operator list (`src/pictures.js`) and cropping them from the rendered page; image-only scan pages embed whole.
- **Printing**: Rasterizes each page with all annotations, form values, and redactions at 200 DPI (150 DPI if restricted
  to low-resolution printing) and auto-selects landscape when most pages are wide.

## Safety & Platform Notes

- **Non-destructive & atomic**: Original files stay untouched until Save is pressed or Save As confirms replacement; writes use
  atomic temp swaps. Files `lopdf` cannot parse can still be viewed and saved as untouched copies. Passwords stay in memory only.
- **Bounded image insertion**: Inserted PNG headers are checked before decoding, rejecting images exceeding 80M pixels.
  External URLs are re-validated in Rust (`http`/`https` only) before opening in the browser.
- **Windows**: One process per open PDF, frameless custom title bar, Snap Layouts manifest. Uses installed Windows
  fonts for paragraph edits (falling back to Noto Serif SC if installed, otherwise Stack Sans + HarmonyOS Sans SC).
- **macOS**: Single process with one window per PDF, native trackpad scroll/pinch/smart-zoom, pixel-level dark-mode
  paper dimming (since WebKit canvas lacks CSS filter parity), `⌘↑`/`⌘↓` navigation, and bundled Carlito font
  (`src-tauri/fonts/`) to preserve Calibri line metrics.
