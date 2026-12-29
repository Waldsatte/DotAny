# dotany-convert — Offline Batch File Format Converter Library (Rust)

> Part of [DotAny](../../README.md) · [Website & Live Demo](https://dotany.app/) · [Download](https://github.com/Waldsatte/DotAny/releases)

`dotany-convert` is the headless Rust conversion library powering the DotAny hub's batch converter, OS context-menu
conversions (**Convert with DotAny**), and the `dotany` CLI. It converts files locally and writes outputs beside each
source using conflict-free filenames without ever opening original files for writing.

Most format families share the exact same crates as the corresponding GUI tools:

| Family | Shared Crate |
| :--- | :--- |
| Images (DotAny Image) | `dotany-picture` (`shared/picture`) |
| Audio (DotAny Audio) | `dotany-sound` (`shared/sound`) + `dotany-sound-encode` (`shared/sound-encode`) |
| Spreadsheets & Databases (DotAny Sheets) | `dotany-table` (`shared/table`) |
| Documents (DotAny Text) | `dotany-words` (`shared/words`) |
| Archives (DotAny Archive) | `dotany-unpack` (`shared/unpack`) |

Formats rendered exclusively in a frontend engine (three.js, PDF.js, Slides) are either reimplemented natively in Rust
or intentionally excluded as listed below.

## Supported Conversions

Read-only formats can be converted as inputs but cannot be chosen as output targets.

| Input Formats | Output Targets | Notes |
| :--- | :--- | :--- |
| `png`, `jpg`, `webp`, `tiff`, `bmp` | `png`, `jpg`, `webp`, `tiff`, `bmp` | Applies EXIF orientation and preserves ICC profiles, EXIF, and XMP. Transparency flattens onto white when saving to JPG. |
| `gif`, `ico`, `tga`, `qoi`, `pbm`, `pgm`, `ppm`, `pnm`, `pam`, `farbfeld`, `pcx`, `iff`, `ilbm`, `lbm` | `png`, `jpg`, `webp`, `tiff`, `bmp` | Read-only inputs. Animated GIF/WebP and multi-page TIFF convert their first frame/page; ICO converts its largest image. HEIC, AVIF, RAW, and arithmetic-coded JPEG are rejected regardless of extension. |
| `mp3`, `flac`, `wav`, `aiff`, `ogg` | `mp3`, `flac`, `wav`, `aiff`, `ogg` | Streamed block by block. MP3 via LAME (128/192/320 kbps), FLAC via libFLAC, Vorbis at 192 kbps, PCM WAV/AIFF at source bit depth (16/24-bit). Preserves title, artist, album, and cover art. Resamples MP3 inputs >48 kHz and downmixes excess channels. Rejects M4A, Opus, AAC, and WMA. |
| `mod`, `xm`, `s3m`, `it`, `au`, `snd`, `voc`, A-law / μ-law WAV | `mp3`, `flac`, `wav`, `aiff`, `ogg` | Read-only inputs. Tracker modules render once via libopenmpt at 48 kHz stereo (up to 30 minutes) with title/artist tags preserved. Rejects ADPCM, G.72x, and unsupported tracker formats. |
| `xlsx`, `xlsm`, `xls`, `xlsb`, `ods`, `fods`, `dbf`, `sqlite` | `csv`, `tsv` | Exports first worksheet values only (dates as `YYYY-MM-DD`, UTF-8 with BOM for Excel compatibility). |
| `xls`, `xlsb`, `ods`, `fods` | `xlsx` | All sheets with values, formulas, and dates (no formatting or merged cells). |
| `dbf` | `xlsx` | Field names as header row, code-page or auto-detected encoding, `.fpt`/`.dbt` memo fields, skipping deleted records. |
| `sqlite`, `sqlite3`, `db` | `xlsx` | One sheet per table plus views readable within 5 s; opened read-only. Rejects tables >1,048,575 rows or databases >5,000,000 cells as `TooLarge`. `.db` is supported in-app but omitted from the OS context menu. |
| `xlsm` | `xlsx` | Byte-for-byte copy with VBA macros and signatures stripped. |
| `csv`, `tsv` | `xlsx`, `csv`, `tsv` | Preserves numeric types while keeping leading-zero IDs (`007`) as text; CSV↔TSV retains source encoding (e.g., GBK). |
| `pdf` | `png` | Renders each page at 2× point size on white via OS PDF APIs (`Windows.Data.Pdf` / Core Graphics). |
| `docx`, `doc`, `rtf`, `odt` | `docx`, `md`, `txt` | `doc`/`rtf`/`odt` → `docx` matches Text's imported view. Markdown preserves headings, lists, tables, bold/italic and writes extracted images beside the file (`<name> Figure 1.png`, localized). Plain text outputs one paragraph per line with tab-separated table cells. |
| `md` | `docx`, `txt` | `docx` is set by `dotany-words`' `note`, as Text's Save As does: headings, lists, tasks, quotes and callouts, code, tables, math, footnotes, highlights and pictures; anything not recognized stays as written. `txt` keeps the words of article-compatible Markdown, and other Markdown as it is. |
| `txt` | `docx`, `md`, `epub` | `epub` builds EPUB 3 (with EPUB 2 `toc.ncx`), splitting chapters automatically at headings (`第一章`, `Chapter 3`, `Prologue`, etc.). Offered when all inputs are `.txt`. |
| `glb`, `gltf`, `obj`, `stl`, `3mf`, `ply`, `off` | `glb`, `obj`, `stl` | Normalizes coordinate systems and units per format. `gltf` → `glb` packs buffers/textures without decoding (preserving animations and Draco/Meshopt). Point-only PLY files are rejected. |
| `zip`, `7z`, `tar`, `tar.gz`, `tar.bz2`, `tar.xz`, `tar.zst`, `rar`, `lzh`, `cpio`, `ar`, `deb`, `rpm`, `gz`, `bz2`, `xz`, `zst` | `zip`, `7z`, `tar` | Single-pass streaming repack with Fast/Balanced/Ultra compression. Auto-detects legacy ZIP filename encodings via `chardetng`. Encrypted archives return `Locked`. |

Intentionally unsupported (`targets` returns `Refusal::Unsupported`, or `Refusal::Video` for video files):
- `pptx`, `ppsx`, `potx` (rendered only by Slides' frontend)
- `pdf` → `docx` (requires PDF.js layout analysis)
- `vox`, `gcode`, `gco`, `nc`, `fbx`, and Draco/Meshopt-compressed `glb`/`gltf` → `obj`/`stl`
- Video transcoding (`mp4`, `mov`, `mkv`, etc.)

## Rust API

Add as a path dependency (`dotany-convert = { path = "../../shared/convert" }`):

```rust
pub fn targets(paths: &[PathBuf]) -> Result<Targets, Refusal>
pub struct Targets { pub family: Family, pub formats: Vec<String> }
pub enum Refusal { Video, Mixed, Unsupported }

pub fn estimate(paths: &[PathBuf], target: &str, opts: &Options) -> u64
pub struct Options { pub quality: u8, pub tone: Tone, pub pack: Pack, pub picture: String, pub lang: String }

pub fn convert(paths: &[PathBuf], target: &str, opts: &Options, progress: impl Fn(f32))
    -> Result<Vec<PathBuf>, ConvertError>
pub struct ConvertError { pub reason: Reason, pub file: PathBuf, pub done: Vec<PathBuf> }
pub enum Reason { Refused(Refusal), Damaged, Unreadable, Locked, Unwritable, TooLarge, Missing(String) }

pub fn notices() -> &'static [Notice]
```

Additional single-file helpers used by `cli/` live under `parts`:
- `parts::picture`: metadata, PNG rendering, and image edits
- `parts::words`: Markdown extraction including Word comments and tracked changes
- `parts::table`: JSON sheet extraction (formulas + values) and UTF-8 CSV/TSV re-encoding
- `parts::{Outputs, ext_of, stem_of, writes_for, decode_text}`

### Usage Notes

- `Family` serializes in lowercase (`picture`, `sound`, `table`, `page`, `pdf`, `words`, `model`, `pack`).
- All inputs in a batch must share one family; files already in the chosen format are skipped.
- Conflicting names increment automatically (`photo (2).jpg`); multi-page PDFs output `name 1.png`, `name 2.png`, etc.
- On error, partial files for the failing input are deleted, earlier completed outputs are preserved in `done`, and
  remaining inputs are skipped.
- `estimate` is fast enough for live slider drags (samples ~250K pixels for images, inspects headers for audio, renders
  page 1 for PDFs, and uses ratios for other families).
- `convert` is blocking and should run on a worker thread (PDF rendering uses its own thread for COM apartment safety).
- Ship `libmp3lame.dll` / `libmp3lame.dylib` alongside binaries using MP3 output, and pass `convertNotices()` from
  `notices.mjs` when generating license notices.

## Building & Architecture

`cargo check` and `cargo build` work with stable Rust (1.80+) on Windows and macOS. C dependencies (LAME, libFLAC,
libopenmpt, libarchive, libwebp) are built by their respective crates. Release builds use `opt-level = "s"`, LTO, and
`codegen-units = 1`.

- `src/lib.rs`: public API and extension-to-family mapping
- `src/out.rs`: unique output naming, hidden `.part` staging, and atomic non-replacing moves
- `src/picture/`, `src/sound/`, `src/table/`, `src/words/`, `src/pack/`, `src/model.rs`, `src/pdf.rs`: family handlers
- `src/parts.rs`: granular helpers for `dotany` CLI
- `src/notices.rs`, `notices.mjs`: C library license notices

Pictures and archives are written by the same code Image and Archive use: `dotany-picture`'s `encode` module and
`dotany-unpack`'s `pack` module. Archive names are written as the source archive has them (no macOS NFC composition,
which Archive applies only to names coming from disk), with every folder first and then the files in the source's
order.

## Safety & Platform Notes

- **Never overwrites existing files**: Writes to hidden temporary files, flushes to disk, and moves using non-replacing
  OS primitives (`MoveFileExW` without `MOVEFILE_REPLACE_EXISTING` on Windows; `renamex_np` with `RENAME_EXCL` on
  macOS). Uncommitted sinks clean up automatically on drop.
- **Bounded memory & magic-byte validation**: Audio, archives, and databases stream; images and Word documents enforce
  available-memory checks (`TooLarge`); file formats are verified by magic bytes rather than extensions alone.
- **Localized placeholders**: Unsupported Word elements export localized placeholder text (`src/words/locked.rs`,
  unit-tested against `text/src/lang/*.json`).
- **Platform differences**: PDF rendering uses `Windows.Data.Pdf` on Windows and Core Graphics (`CGPDFDocument`) on
  macOS, so font/form rendering may differ slightly from DotAny PDF's PDF.js view. Other platforms return
  `Unsupported` for PDF conversion.
