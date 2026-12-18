# DotAny Slides — PPTX Presentation Editor & Presenter

> Part of [DotAny](../README.md) · [Website & Live Demo](https://dotany.app/) · [Download](https://github.com/Waldsatte/DotAny/releases)

DotAny Slides opens, edits, presents, and exports PowerPoint presentations locally without modifying the source file
until you save. It is a [Tauri 2](https://tauri.app) app (`src/` plain JavaScript bundled with esbuild + `src-tauri/`
Rust backend) for Windows (WebView2) and Apple silicon macOS.

## Supported Formats

| Format | Opens | Saves As |
| :--- | :--- | :--- |
| PPTX | Editable | PPTX, PDF, PNG |
| PPSX (slide show), POTX (template) | Editable | Same format, PDF, PNG |
| PPTM, PPSM, POTM (macro-enabled) | View-only (macros never read or executed) | PPTX (macros stripped), PDF, PNG |

Formats are verified by magic bytes: compound OLE files indicate encrypted decks or legacy binary `.ppt` and are
rejected with a notice (no binary `.ppt` parser is compiled in). PDF and PNG saves act as copies and leave the window
on the open presentation.

## Features

- **Slide & object editing**: Single-slide and thumbnail grid views; add, duplicate, hide, delete, and drag-reorder
  slides; select, move, resize, rotate, and reorder shapes, text boxes, images (PNG/JPG/GIF/BMP), and embedded audio/
  video (`MP4`, `M4V`, `MOV`, `WMV`, `AVI`, `MP3`, `WAV`, `M4A`, `WMA`, `OGG`, `FLAC`); edit text in place (size, bold,
  italic, underline, alignment, bullets, color), fill, stroke, slide transitions, shape animations, and speaker notes;
  full undo/redo, info panel, Save (`Ctrl+S`), Save As (`Ctrl+Shift+S`), and printing.
- **Presentation & presenter view**: Full-screen slideshow with animations, transitions, embedded media playback, laser
  pointer, black-screen toggle, and multi-screen presenter view (current slide, next slide, and speaker notes).
- **Exports**: Native slide-size PDF (original quality or compressed JPEG images) and numbered PNG exports at 1280,
  1920, or 3840 px width (`name-01.png`).

## Building

From this directory, with Node.js and stable Rust (MSVC toolchain on Windows):

```powershell
npm ci
npx tauri build --no-bundle
```

This runs `node scripts/build.mjs` (generating `dist/`, `src/icons.js`, and `src/notices.generated.js`) and produces
`dotany-slides.exe` in `release/` under `CARGO_TARGET_DIR` (or `src-tauri/target`).

## Code Layout

- **Rust backend (`src-tauri/src/`)**:
  - `app.rs`: `TOOL` metadata, file I/O, PDF printing, media file pickers, links, fullscreen, and Windows media bridge.
  - `media_foundation.rs` / `media_macos.rs`: OS playback bridge for embedded WMV/AVI/WMA media on Windows (no-op on
    macOS).
  - `mac.rs`: WKWebView PDF printing, Core Graphics PNG rendering, AVI remuxing, and multi-monitor presenter window.
- **Shared crates**: `dotany-base` (`../shared/rust`) and `dotany-repack` (`../shared/repack`, macOS AVI remuxing).
- **Frontend (`src/`)**:
  - `main.js`, `deck.js` (OOXML unzip/inheritance/themes/transitions), `paint.js` (DOM/vector slide renderer),
    `chart.js`, `edit.js` (surgical PPTX serializer & macro stripping), `picture.js`, `system-film.js`, `presenter.js`,
    `backend.js`, `lang/`, `styles.css`.

## Architecture & Safety Guarantees

- **Surgical PPTX saving**: Only modified XML parts are re-serialized (`saveDeck` in `edit.js`); untouched slides,
  media, and unsupported OOXML extensions copy verbatim without recompressing embedded media.
- **Macro stripping**: Saving `.pptm`/`.ppsm`/`.potm` as `.pptx` removes `vbaProject.bin`, VBA signatures, and
  references, updates the main content type, and switches the window to the new editable `.pptx`.
- **Safe parsing**: No macros execute; hyperlinks require `http`/`https` and open in the system browser; individual ZIP
  parts expanding to ≥512 MB are skipped. Atomic temporary-file writes guarantee failed saves never corrupt the
  original file.
- **Media playback without bundled codecs**: Standard web media plays natively in the WebView; WMV/AVI/WMA/ASF on
  Windows stream via runtime-loaded Media Foundation shared buffers (gracefully degrading on Windows N editions).

## Platform Notes (Windows & macOS)

- **Windows**: One process per deck, frameless custom title bar, Snap Layouts manifest, PDF export via WebView2
  `ICoreWebView2_7::PrintToPdf`, and PNG export via in-page SVG-to-canvas rendering.
- **macOS**: Single process with one window per deck, multi-monitor presenter window synced back to the slideshow
  window, WKWebView PDF printing + Core Graphics PNG rasterization (`pdf_pictures`), lossless AVI remuxing via
  `dotany-repack`, and clear notice for unsupported WMV/WMA media.
