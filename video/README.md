# DotAny Video — Native Video Player & Lossless Keyframe Trimmer

> Part of [DotAny](../README.md) · [Website & Live Demo](https://dotany.app/) · [Download](https://github.com/Waldsatte/DotAny/releases)

DotAny Video plays video files, trims them losslessly on keyframes without re-encoding, edits title and cover metadata,
and renders embedded or external subtitles, leaving the original file untouched until you save a copy. It is a
[Tauri 2](https://tauri.app) app with a plain JavaScript frontend in `src/` (bundled with esbuild) and a Rust backend
in `src-tauri/` for Windows (WebView2) and Apple silicon macOS.

DotAny Video bundles no video/audio codecs. Playback delegates entirely to OS decoders, and saving rewrites only
container metadata and framing around untouched media streams.

## Supported Formats

| Format | Extensions | Playback Backend | Lossless Trim, Title & Cover | Saves As |
| :--- | :--- | :--- | :--- | :--- |
| MP4, MOV | `.mp4` `.m4v` `.mov` | OS webview player (WebView2, WKWebView) | Yes | Same extension |
| Matroska | `.mkv` | Windows: WebView2. macOS: direct for VP8/VP9, remuxed on the fly otherwise | Yes | Same extension |
| WebM | `.webm` | OS webview player | Yes | Same extension |
| AVI | `.avi` | Windows: Media Foundation. macOS: remuxed on the fly | No | Exact copy |
| WMV | `.wmv` | Windows: Media Foundation. macOS: not supported | No | Exact copy |
| External subtitles | `.srt` `.vtt` `.ass` `.ssa` | Rendered over video (never muxed into output) | — | — |
| Embedded subtitles | MKV/WebM: SRT, ASS, SSA, WebVTT. MP4/MOV: tx3g, QuickTime text, WebVTT | Rendered over video; preserved verbatim on save | — | — |

Format detection checks magic bytes rather than extensions: non-video bytes with a video extension report as corrupted,
and ISO-BMFF image formats (HEIC, HEIF, AVIF) are rejected. Saved files always retain their source container format
since no transcoding occurs.

Codec playability depends on the host OS: the frontend renders the first video frame off-screen before taking over the
window, so undecodable files report an error without interrupting an already-open video. If an audio track cannot be
decoded, video still opens and notifies you once playback detects silence after ~1 second.

## Features

- **Playback & navigation**: Play/pause, seek ±5 s with arrow keys (±10 s with `Shift`, or `J` / `L`), volume (up/down
  arrows), playback speed, native fullscreen, previous/next video in folder, a playback mode (on through the folder
  alphabetically, repeat the folder, repeat one video, or stop at the end), and playback resume across the last 200
  videos (one reopened within seconds of closing its tab starts over).
- **Lossless keyframe trimming**: Trim handles snap exclusively to keyframes or stream boundaries so no re-encoding is
  needed; preview playback loops/stops at the trim out-point.
- **Metadata & subtitles**: Edit title and cover art (from an image file or current frame), switch embedded subtitle
  tracks, or open/drop external subtitle files (sidecar subtitles matching the video filename such as `Video.srt` or
  `Video.zh.ass` auto-load). Saving always writes a new file; the original is never modified.

## Building

From this directory, with Node.js and stable Rust (MSVC toolchain on Windows):

```powershell
npm ci
npx tauri build --no-bundle
```

This runs `node scripts/build.mjs` (which executes `scripts/check-deps.mjs` first, then generates `dist/`,
`src/icons.js` from `lucide-static`, and `src/notices.generated.js` via `shared/scripts/notices.mjs` using
`shared/scripts/build.mjs`), then compiles `dotany-video.exe` into `<CARGO_TARGET_DIR>/release/` (default
`src-tauri/target/release/`). macOS `.app` bundles, `Info.plist`, and `lproj/` localization directories are built by
`shared/scripts/mac-release.mjs` and `shared/scripts/mac-plist.mjs`.

`scripts/check-deps.mjs` fails the build if any codec or third-party container crate (`ffmpeg`, `libav`, `x264`,
`x265`, `dav1d`, `vpx`, `symphonia`, `mp4parse`, Matroska crates, etc.) enters the Rust dependency tree.

## Project Structure

**Rust backend** (`src-tauri/src/`):

- `app.rs`: Tool definition (`TOOL`), per-window video state, and Tauri IPC commands.
- `formats.rs`: Extension and magic-byte container detection.
- `media.rs`: Shared container metadata, edit descriptors, and save plans (`Plan`). `mp4.rs` (MP4/M4V/MOV) and `mkv.rs`
  (MKV/WebM) reference each other and `limits` via `super::` so the `dotany` CLI can compile them directly as well.
- `stream.rs`: HTTP-range streaming over the custom `dotfilm:` protocol in ≤ 8 MB chunks.
- `platform/`: OS-specific playback backends — `media_foundation.rs` (Windows AVI/WMV frame server) and `macos.rs`
  (macOS on-the-fly QuickTime remuxing).

**Shared crates**:

- `dotany-base` (`../shared/rust`): Window chrome, atomic saves (`atomic`), settings, recent files, file watching,
  fonts, sibling-file discovery, and OS abstractions.
- `dotany-repack` (`../shared/repack`, macOS only): Zero-decode MKV/AVI to QuickTime/MP4 remuxer.

**Frontend** (`src/`):

- `main.js`: Window controller, timeline/trim dock, subtitles UI, metadata panel, and export flow.
- `player.js`: Reusable `<video>` wrapper decoupled from window state. `system-film.js`: Canvas-based adapter matching
  `player.js` for Windows Media Foundation playback. `subtitles.js`: External and embedded subtitle parser/renderer.
  `backend.js`: Rust IPC wrappers. `i18n.js` & `lang/`: Tool-specific translations.
- Shared UI from `shared/web` (`@dotany/web/...`): Window chrome, menus, settings, Save As dialog, shortcuts, trackpad
  gestures, audio feedback, shared translations, and license notices. `shared/web/family.css` loads before
  `src/styles.css`.

## Architecture

- **Range-streamed native playback**: `<video>` loads the open file via `dotfilm:`, which serves only the window's
  active video in ≤ 8 MB range chunks, delegating all decoding to WebView2 (Windows) or WebKit (macOS).
- **Safe staged opening**: Rust parses container metadata first (`Media::open`; unparseable containers still attempt
  playback with editing disabled). Video then loads into an off-screen `<video>` and swaps into the viewport only after
  its first frame paints, keeping any currently open video intact if loading fails.
- **Plan-before-write saves**: Export builds a complete `Plan` (generated header bytes + source byte ranges) before
  opening the output file. This gives exact output sizes in the Save As dialog, validates feasibility before touching
  disk, and writes atomically via a temp file in the target folder.
- **Lossless trimming**: Keyframe tables are read from MP4 sample tables (`stss`), Matroska `Cues`, or a full block
  scan when cues are absent.
  - **MP4 / M4V / MOV**: Rebuilds sample tables for the trimmed range and emits an edit list (`elst`) aligning audio/
    video start times while hiding pre-roll frames. Fragmented MP4s flatten into standard files. Text/chapter tracks
    clamp their boundary samples and drop legacy QuickTime `chpl` atoms. One silent pre-roll audio sample is kept behind
    the edit list so audio decoders prime cleanly. Offsets >4 GB upgrade to `co64`, and `moov` is placed first for fast
    start.
  - **MKV / WebM**: Copies whole clusters verbatim, modifying only boundary clusters to drop out-of-range blocks and
    adjust their 16-bit relative timestamps. Rebuilds `SeekHead` and `Cues`, shifts chapters to match the cut, and drops
    stale muxer statistics.
  - Videos with complex multi-segment edit lists disable trimming (with notice) while keeping title/cover editing;
    encrypted streams (MP4 protected tracks or Matroska ContentEncryption) disable all editing.
- **Title & cover art**: MP4 writes `moov/udta/meta/ilst` (`©nam` and `covr`, removing conflicting legacy QuickTime
  titles). MKV writes Info `Title` and attaches `cover.jpg` or `cover.png` (WebM writes the same attachment, which
  players display though strict WebM validators disallow it). Filename-derived default titles are only written if edited.
- **Subtitles**: External files decode as UTF-8, BOM UTF-16, or GBK fallback. ASS/SSA strips custom styling,
  positioning, drawings, and comments, rendering clean text in DotAny's subtitle style with stacked concurrent lines.
  Embedded track metadata loads on open; track text is extracted on demand (`read_track`) from MKV clusters (via cues
  when available, or full scan) or MP4 sample tables, inflating zlib-compressed blocks with `miniz_oxide` and excluding
  QuickTime chapter tracks. Bitmap subtitle tracks (PGS, VobSub, DVB) are listed as non-renderable rather than decoded.
  Saves preserve all embedded tracks verbatim and re-select the active track after reopening.

## Safety & Design Details

- **Concurrent modification guard**: Because a save `Plan` references byte offsets in the source file, export verifies
  source size and mtime both before starting and immediately prior to atomic swap. External changes to an open file
  pause playback and display a reload banner.
- **Safe failure recovery**: The OS save dialog prompts before overwriting; any write failure leaves all files untouched,
  retains edits in the window, and displays the error. Successful saves switch the window to the newly written file at
  the same timestamp.
- **Zero transcoding**: Media payload bytes are copied unread; only container boxes (MP4) or EBML elements (Matroska)
  are rewritten.
- **True native fullscreen**: Fullscreen toggles the native OS window rather than HTML element fullscreen.
- **Malformed-container bounds checks**: Every declared size and count validates against actual file length before
  allocating memory, rejecting corrupt or adversarial headers safely.

## Platform Notes

- **Windows**: Runs one process per video window with a custom title bar (`windows-app-manifest.xml` enables Windows
  10/11 Snap Layouts).
  - AVI and WMV play through Windows Media Foundation's media engine in headless frame-server mode on a dedicated
    thread: decoded BGRA frames copy into a 3-deep WebView2 shared buffer and render onto `<canvas>` via `VideoFrame`.
    `SystemFilm` (`system-film.js`) implements the same interface as `RealFilm` (`player.js`).
  - Media Foundation loads dynamically at runtime so Windows N editions still start and report unsupported playback
    cleanly. AVI/WMV playback is read-only (no trim/metadata editing; Save As performs a byte copy), and non-square
    pixel aspect ratios embedded solely inside AVI video bitstreams are not read by Windows.
  - Supported codecs depend on the installed WebView2 Runtime and Windows codec extensions.
- **macOS**: Runs as a single multi-window process. WKWebView plays MP4, MOV, WebM, and VP8/VP9 MKV natively. Other
  containers remux on the fly to QuickTime/MP4 without decoding or disk writes via `dotany-repack`: MKV with H.264,
  HEVC, MPEG-4 Part 2, MPEG-2, or MJPEG video, and AVI with H.264, MPEG-4 Part 2, MJPEG, or DV video. Unsupported video
  codecs are rejected and unsupported audio tracks are omitted.
  - WMV reports explicitly as unsupported on macOS. WebM/MKV with AV1 queries WKWebView codec support upfront because
    its WebM player stalls silently on unsupported AV1 (avoiding the 30-second first-frame timeout).
  - Matroska attachments (covers/fonts) preceding `Cluster` elements hang WKWebView's WebM player; the stream server
    masks that byte range as an equal-length EBML `Void` element in memory without altering the file on disk.
  - After seeking while paused, the frontend nudges playback position by 1 ms to work around WKWebView failing to paint
    the target frame.
  - Two-finger horizontal trackpad swipes scrub the timeline. `⌘` and `⌃` shortcuts stay reserved for macOS, `⎋` exits
    fullscreen natively, and the title bar stays docked above the video in windowed mode (hiding only in fullscreen).
