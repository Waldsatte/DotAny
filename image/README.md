# DotAny Image — Color-Managed Image Viewer, Editor & Format Converter

> Part of [DotAny](../README.md) · [Website & Live Demo](https://dotany.app/) · [Download](https://github.com/Waldsatte/DotAny/releases)

DotAny Image opens, edits, and converts images non-destructively, leaving the original file untouched until you save.
It is a [Tauri 2](https://tauri.app) app with a plain JavaScript frontend in `src/` (bundled with esbuild) and a Rust
backend in `src-tauri/` for Windows (WebView2) and Apple silicon macOS.

## Supported Formats

| Format | Opens | Saves As |
| :--- | :--- | :--- |
| JPG, PNG, WebP | Yes | JPG, PNG, WebP |
| BMP, TIFF (all pages) | Yes | Same format, PNG, JPG, WebP |
| GIF, animated WebP | Yes (with playback) | GIF, WebP, PNG |
| ICO (all sizes) | Yes | ICO, PNG |
| SVG | Yes | SVG (exact copy), PNG |
| TGA, QOI, PBM, PGM, PPM, PAM, farbfeld, PCX, IFF ILBM | Yes (read-only) | PNG, JPG, WebP |

Format detection inspects magic bytes rather than file extensions. HEIC, AVIF, PSD, JPEG XL, JPEG 2000, JPEG XR, and
camera RAW files are rejected with a clear notice, even if renamed to `.jpg`. No decoders for those formats are
compiled in; `scripts/check-deps.mjs` runs on every build and fails if any crate or `image` crate feature enabling them
enters the dependency graph.

## Features

- **Viewing & folder navigation**: Zoom and pan (drag, or hold `Space` and drag), step to the previous/next image in
  the folder (arrow keys, or `Space` / `Shift+Space`; on animated images `Space` toggles play/pause), sorted by capture
  time (oldest first) or filename (`Settings › Interface`), paste from clipboard, print, move to Recycle Bin / Trash
  with `Delete` (advancing to the next image), and fullscreen via `F11` on Windows.
- **Non-destructive editing**: Rotate, flip, crop (freeform or aspect ratio), adjust exposure, contrast, saturation,
  temperature, highlights, and shadows (or apply presets), freehand brush, text annotations, undo/redo, resize on save,
  and strip EXIF/metadata. Animated images support rotate, flip, and crop; SVGs can be viewed, printed, saved, or
  opened as source in DotAny Text when installed.
- **CLI integration**: The `dotany` CLI (`../cli`) delegates image edits to DotAny Image via an `edit` job
  (`@dotany/web/job.js`), executing the same editing and export pipeline headless without displaying a window.

## Building

From this directory, with Node.js and stable Rust (MSVC toolchain on Windows):

```powershell
npm ci
npx tauri build --no-bundle
```

This runs `node scripts/build.mjs` (generating `dist/`, `src/icons.js` from `lucide-static`, and
`src/notices.generated.js` via `shared/scripts/notices.mjs` using `shared/scripts/build.mjs`), then compiles
`dotany-image.exe` into `<CARGO_TARGET_DIR>/release/` (default `src-tauri/target/release/`). macOS `.app` bundles,
`Info.plist`, and `lproj/` localization directories are built by `shared/scripts/mac-release.mjs` and
`shared/scripts/mac-plist.mjs`.

## Project Structure

**Rust backend** (`src-tauri/src/`):

- `app.rs`: Tool definition (`TOOL`), per-window image state, and Tauri IPC commands.
- `decode.rs`: Decodes raw bytes into upright 8-bit RGBA slots (per TIFF page, ICO size, or animation frame).
  `store.rs`: In-memory and temp-file frame storage for animated images.
- `export.rs`: Export planning and size estimation; the format-specific encoding is `dotany-picture`'s `encode.rs`.
- `colour.rs`: ICC color profile handling. `svg.rs`: SVG sanitizer. `folder.rs`: Sibling-image discovery and sorting
  (EXIF capture timestamp with its timezone when present, else local time, falling back to mtime; or alphabetical).
  `memory.rs`: Available-memory checks before decoding oversized images.

**Shared crates**:

- `dotany-picture` (`../shared/picture`, shared with Hub's batch converter): `formats.rs` (magic-byte sniffing and
  explicit rejections), `ops.rs` (transforms, adjustments, compositing, resizing), `metadata.rs` & `exif.rs`,
  `pcx.rs` and `ilbm.rs` decoders, and `encode.rs` (JPG, PNG, WebP, GIF, BMP, ICO and TIFF writers, behind the `encode`
  and `encode-gif` features).
- `dotany-base` (`../shared/rust`): Window chrome, atomic saves, settings, recent files, file watching, fonts, and OS
  abstractions. Image implements `can_open` directly so renamed camera RAW/HEIC files report as unsupported rather than
  corrupted, and tells the watcher to ignore timestamp-only changes when bytes are identical.

**Frontend** (`src/`):

- `main.js`: Window controller, canvas viewport, and editing tools. `render.js`: WebGL (with CPU fallback) shader
  rendering for adjustments. `backend.js`: Rust IPC wrappers. `i18n.js` & `lang/`: Tool-specific translations layered
  over shared strings.
- Shared UI from `shared/web` (`@dotany/web/...`): Window chrome, menus, settings, Save As dialog, fonts, text caret,
  shortcuts, trackpad gestures, audio feedback, shared translations, and license notices. `shared/web/family.css` loads
  before `src/styles.css`.

## Architecture

- **Immutable source pixels**: Decoded pixels live in Rust and are never mutated in place. Each slot tracks a
  non-destructive edit recipe (orientation, crop, adjustments, drawings), so undo/redo costs zero pixel copies and
  rotation at preview time is instantaneous. Both preview and export execute the recipe in a fixed order: rotate/flip,
  crop, adjustments, annotations, resize.
- **Progressive previews & high-zoom sharpness**: On launch, a fast ≤ 2048 px preview loads immediately. With GPU
  acceleration, images up to 16 MP (max 8192 px long edge) stream to the frontend at 1:1; larger images use a ≤ 4096 px
  proxy (≤ 2048 px on CPU fallback). Zooming past proxy resolution requests sharp viewport tiles from Rust through the
  exact same pixel pipeline used for saving. Pixels transfer via the custom `dotpix:` protocol rather than JSON IPC so
  large bitmaps never block the UI.
- **Vector/text annotations**: Brush and text strokes rasterize in the browser to leverage native font shaping. On
  save, the frontend re-rasterizes annotations at full resolution in ≤ 4096 px tiles using the same renderer, and Rust
  composites them over the source pixels.
- **WYSIWYG parity**: Adjustment math is implemented identically in GLSL, JavaScript (`render.js`), and Rust
  (`shared/picture/src/ops.rs`).

## Safety & Design Details

- **ICC color management**:
  - Edits operate in the image's native RGB color space, and embedded RGB ICC profiles are preserved when saving JPG,
    PNG, WebP, and TIFF so wide-gamut photos retain their gamut. Stripping EXIF/metadata preserves the ICC profile.
  - On screen, pixels convert to sRGB via a 33×33×33 3D LUT on the GPU (built with `qcms`) so wide-gamut images do not
    appear washed out. Display monitor profiles are not applied.
  - Formats without ICC support (GIF, BMP, ICO) convert to sRGB on export (clipping out-of-gamut colors) and note this
    in the Save As dialog.
  - Adjustment sliders operate on native profile values, so response differs slightly between wide-gamut and sRGB
    images. Brush and text colors are picked in sRGB and converted into the image's profile.
  - Grayscale and CMYK profiles are not carried after decoding to RGB; CMYK inputs convert to RGB. PNG `gAMA` and
    `cHRM` chunks without an ICC profile are ignored.
- **Lossless JPEG rotation**: Pure rotate/flip operations on a JPEG update only the EXIF orientation tag without
  re-encoding compressed blocks (avoiding edge trimming on dimensions not divisible by 8 or 16). Changing quality,
  cropping, adjusting, annotating, or resizing triggers re-encoding.
- **Metadata & EXIF stripping**: EXIF/XMP metadata is preserved by default; when pixels change, orientation resets to
  upright, dimensions update, and stale embedded thumbnails are removed. Stripping metadata retains only the ICC
  profile (plus an orientation-only EXIF tag on losslessly rotated JPEGs), truncates trailing data after JPEG EOI
  (such as motion-photo clips), and verifies the output before writing — failing the save if residual metadata remains.
  TIFF exports drop MakerNotes with internal offset dependencies; BMP, GIF, and ICO note that metadata cannot be
  carried.
- **Atomic & lossless-by-default saves**: Files write to a temp file in the target directory, flush, and swap
  atomically. Unedited saves with default quality perform a byte-for-byte copy, preserving 16-bit depth and auxiliary
  chunks. Saving in the same format retargets the window to the new file; exporting to another format leaves the window
  on the original document.
- **8-bit editing pipeline**: Editing operates at 8 bits per channel; re-encoding higher bit-depth images warns about
  bit-depth reduction in the Save As dialog.
- **SVG sanitization**: Before display, `svg.rs` reconstructs a clean SVG containing only drawing elements — stripping
  scripts, event handlers, `DOCTYPE`, `foreignObject`, embedded documents, and external links (allowing only internal
  references and embedded data-URI rasters). The sanitized output renders inside an `<img>` tag under a strict CSP. The
  original file on disk is untouched, and saving as SVG writes an exact copy.
- **Animated image memory bounds**: Decoded frames stream incrementally; the first 256 MB reside in RAM and overflow
  spills to a temp file cleaned up on close. Background decoding continues during playback. The frontend caches at most
  128 MB of frames capped at 1600 px on the long edge, while original file bytes stay available for exact-copy saves.
  Animated PNGs display their first frame and warn before re-encoding drops extra frames.
- **Out-of-memory guard**: Images exceeding available system memory are refused upfront with an explicit error instead
  of exhausting RAM.

## Platform Notes

- **Windows**: Runs one process per image window with a custom title bar rendered by the frontend.
  `windows-app-manifest.xml` declares Windows 10/11 compatibility so Windows Snap Layouts appear on the maximize
  button. Available memory is queried via `GlobalMemoryStatusEx`.
- **macOS**: Runs as a single multi-window process. On Retina displays, high-zoom viewport tiles render at native
  device pixel resolution. Trackpad gestures support two-finger panning, pinch-to-zoom, two-finger 90° rotation, and
  two-finger double-tap smart zoom (mouse wheel zooms). Available memory reads `kern.memorystatus_level`. Printing
  passes physical sheet height explicitly because WebKit maps `vh` to window height during print.
