# DotAny Archive — Streaming Archive Manager (ZIP, 7z, TAR, RAR, DEB, RPM)

> Part of [DotAny](../README.md) · [Website & Live Demo](https://dotany.app/) · [Download](https://github.com/Waldsatte/DotAny/releases)

DotAny Archive browses, edits, extracts, and creates archives non-destructively, leaving the original file untouched
until you save. It is a [Tauri 2](https://tauri.app) app with a plain JavaScript frontend in `src/` (bundled with
esbuild) and a Rust backend in `src-tauri/` for Windows (WebView2) and Apple silicon macOS.

## Supported Formats

| Format | Opens | Saves As |
| :--- | :--- | :--- |
| ZIP | Yes (ZipCrypto and AES passwords) | ZIP (optional AES-256 encryption) |
| 7z | Yes (including encrypted headers/filenames) | 7z (optional AES-256 encryption) |
| TAR, TAR.GZ | Yes | TAR, TAR.GZ |
| RAR (4 and 5) | Yes (read-only) | ZIP |
| TAR.BZ2, TAR.XZ, TAR.ZST (`.tbz2`, `.txz`, `.tzst`) | Yes (read-only) | TAR.GZ |
| Single compressed file (`.gz`, `.bz2`, `.xz`, `.zst`) | Yes (read-only, shown as single-entry archive) | ZIP |
| LZH/LHA, cpio (raw or compressed), ar, `.deb`, `.rpm` | Yes (read-only) | ZIP |

RAR and other read-only formats are never written; saving edits exports to ZIP (or TAR.GZ for compressed TARs).

## Features

- **Browse & inspect**: Navigate directories with a breadcrumb bar, search across all folders, quick-preview text or
  images (`Space`), view entry stats and compression ratios, and verify checksums across every entry.
- **Extract & open**: Extract all or selected entries, drag entries directly out onto the desktop or into a file
  manager, or open entries in matching sibling DotAny tools (falling back to the OS default app).
- **Edit & create**: Add files/folders via picker or drag-and-drop, create folders, rename, delete, move entries
  between folders or reorder in archive order (third click on a column header), undo/redo, create empty archives, and
  save with configurable compression levels (fast, balanced, smallest) and optional AES-256 password.
- **Legacy encodings & context menus**: Override garbled legacy filenames (old ZIP, LHA, cpio, ar) between UTF-8, GBK,
  Big5, and Shift-JIS from the Info panel. Optionally register OS context-menu actions in Settings. Right-clicking
  entries opens row actions; right-clicking empty space offers Add Files / Add Folder.

## Building

From this directory, with Node.js and stable Rust (MSVC toolchain on Windows):

```powershell
npm ci
npx tauri build --no-bundle
```

This builds the frontend via `node scripts/build.mjs` (extending `shared/scripts/build.mjs` with `lucide-static` icons
and the `libarchive` license text in `src/notices.generated.js` via `shared/scripts/notices.mjs`), then compiles
`dotany-archive.exe` into `<CARGO_TARGET_DIR>/release/` (default `src-tauri/target/release/`). macOS `.app` bundles,
`Info.plist`, and `lproj/` localization directories are built by `shared/scripts/mac-release.mjs` and
`shared/scripts/mac-plist.mjs`.

## Project Structure

**Rust backend** (`src-tauri/src/`):

- `app.rs`: Tool definition (`TOOL`), per-window archive state, active background job (extract, save, verify), and
  Tauri IPC commands.
- `pack.rs`: Archive creation/writing (ZIP, 7z, TAR, TAR.GZ) through `dotany-unpack`'s writer, composing names to NFC
  on macOS first. `extract.rs`: Safe streaming extraction. `dragout.rs`: OS drag-out support (Windows and macOS).
- `platform.rs`: System file opening, reveal-in-folder, and macOS path/filename helpers.
- `shellmenu.rs` (Windows) and `shellmenu` in `lib.rs` (macOS): OS context-menu integration.

**Shared crates**:

- `dotany-unpack` (`../shared/unpack`, shared with Hub's batch converter): `source.rs` (single-pass archive order
  streaming), `codec.rs` (pure-Rust stream decompression), `libarchive.rs` (RAR, LHA, cpio, ar via vendored
  libarchive in `vendor/`), and `pack.rs` (the ZIP, 7z, TAR and TAR.GZ writer, behind the `pack` feature).
- `dotany-base` (`../shared/rust`): Window chrome, atomic saves, settings, recent files, file watching, fonts, and OS
  abstractions.

**Frontend** (`src/`):

- `main.js`: Window controller, virtualized file list, panels, undo stack, and Extract / Save As dialogs. `backend.js`:
  Rust IPC wrappers. `lang/`: Tool-specific translations. `names.js` & `jobs.js`: Pure helpers (filename rules, extract
  destination logic, and headless `extract`/`compress` jobs invoked by the `dotany` CLI).
- Shared UI from `shared/web` (`@dotany/web/...`): Window chrome, menus, settings, Save As dialog, fonts, text caret,
  shortcuts, audio feedback, shared translations, and license notices.

## Architecture

- **Flat path model**: The frontend represents the archive as a flat path list (including directories) and manages all
  editing and undo state. Original entries track their disk index; newly added files track their filesystem path. Rust
  receives the desired target manifest on save.
- **Single-pass streaming**: Extraction traverses the archive once in native order, streaming requested entries without
  re-decoding solid 7z blocks or TAR.GZ streams and without buffering full entries in RAM. Saving computes the longest
  subsequence still in original archive order to stream in one pass, staging only reordered entries into a temp folder.
  Saves write via `dotany_base::atomic::atomic_produce`.
- **Drag-out extraction (`dragout.rs`)**: Dragged entries extract to a dedicated temp subdirectory (propagating the
  source archive's internet quarantine mark) before initiating native OS drag-and-drop. Temp drag folders expire after
  one hour and are swept on the next drag or app startup so slow drop targets finish copying safely.
- **Single-file compression (`codec.rs`)**: gzip, bzip2, xz, and zstd streams are identified by magic bytes and decoded
  by pure-Rust crates (`flate2`, `bzip2`, `lzma-rust2`, `ruzstd`). Inner payloads inspect automatically as TAR, cpio,
  or a single virtual entry named without the compression suffix (`server.log.gz` -> `server.log`, `.tgz` -> `.tar`).
  Streams read to EOF on open to determine exact size and reject truncated streams upfront. Extracting a single-file
  archive writes directly beside the archive without wrapping it in a folder.
- **Filename encoding**: UTF-8-flagged ZIP, 7z, and RAR names decode directly as text; raw legacy bytes pass to the
  frontend for encoding detection (UTF-8, GBK, Big5, Shift-JIS) with manual override in the Info panel. Saved archives
  always write UTF-8 (ZIP UTF-8 flag, TAR PAX headers compatible with Windows `tar`).
- **libarchive integration (`libarchive.rs`)**: Vendored libarchive 3.8.11 (`shared/unpack/vendor/libarchive`) builds
  via `build.rs` with a minimal `vendor/libarchive-config.h` enabling only the read core and RAR/LHA/cpio/ar readers
  without external C compression libraries. Compressed cpio (`initramfs`) and RPM payloads decompress in Rust before
  streaming to libarchive; RPM lead/headers skip in Rust (`source.rs`). `.deb` archives expose their three ar members
  (`debian-binary`, `control.tar.*`, `data.tar.*`), omitting ar symbol tables. Encrypted RAR entries report as
  unsupported since libarchive cannot decrypt RAR.

## Security & Safety

- **Zip Slip & overwrite protection**: Extraction rejects `..` traversal, strips drive letters/colons, neutralizes
  Windows reserved device names, auto-renames colliding top-level outputs to prevent overwrites, creates symlinks last
  only when targets resolve inside the destination root, cleans up partial output on cancel, and avoids redundant folder
  wrapping when an archive already has a single top-level directory.
- **Integrity checks**: Every 7z entry is validated against its stored size and checksum (catching wrong passwords that
  truncate streams silently); corrupt entries are reported and their partial files deleted.
- **Atomic saves**: New archives write to a temp file in the destination directory and swap atomically; failures leave
  the existing archive intact and retain edits in the window.
- **Executable launch guard**: Opening an entry extracts to a temp folder first and blocks executables, scripts,
  installers, disk images, shortcuts, macro-enabled Office files, and macOS `.app` bundles unless opened by a sibling
  DotAny tool.
- **Mark-of-the-Web propagation**: Files extracted or opened from internet-marked archives inherit Windows
  `Zone.Identifier` or macOS `com.apple.quarantine` attributes so SmartScreen, Office Protected View, and Gatekeeper
  continue to apply.
- **Window-scoped jobs**: Each window owns its archive and background job; progress reports only to the owning window
  and cancels automatically when the window closes.

## Platform Notes

- **Windows**: Runs one process per archive window with a custom title bar (`windows-app-manifest.xml` enables Windows
  10/11 Snap Layouts). Optional shell integration (`shellmenu.rs`) writes and cleans up only
  `HKCU\Software\Classes\SystemFileAssociations\.<ext>\shell\DotAnyArchive.Open` and
  `HKCU\Software\Classes\{*,Directory}\shell\DotAnyArchive.Pack` (shown under "Show more options" on Windows 11).
  Passing `--pack <path>` starts a new archive preloaded with that file or folder.
- **macOS**: Runs as a single multi-window process. Context-menu integration installs two Finder Quick Actions (Open
  with DotAny Archive, Compress with DotAny Archive). Filenames normalize to composed NFC (countering APFS/HFS+ and
  libarchive RAR NFD decomposition). Finder metadata (`.DS_Store`, `._*`, `__MACOSX/`) is filtered out when listing,
  extracting, or packing. POSIX permissions and symlinks from ZIP, 7z, TAR, and RAR are preserved on extraction.
