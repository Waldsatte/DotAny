# DotAny Recorder — Crash-Safe Local Audio Recorder (WAV, FLAC, MP3)

> Part of [DotAny](../README.md) · [Website & Live Demo](https://dotany.app/) · [Download](https://github.com/Waldsatte/DotAny/releases)

DotAny Recorder captures microphone audio with pause/resume and timestamp markers, streaming samples continuously to
disk so crashes lose almost nothing. It plays recordings back, exports copies as WAV, FLAC, or MP3, and can hand off
any take to DotAny Audio for editing. It is a [Tauri 2](https://tauri.app) app with a plain JavaScript frontend in
`src/` (bundled with esbuild) and a Rust backend in `src-tauri/` for Windows (WebView2) and Apple silicon macOS.

## Supported Formats

| Format | Records | Opens | Saves As |
| :--- | :--- | :--- | :--- |
| WAV (16-bit PCM, mono/stereo, 8–192 kHz) | Yes (mono, device sample rate) | Yes (16-bit PCM WAV only) | WAV, FLAC, MP3 |

Format detection inspects magic bytes rather than extensions: non-16-bit PCM WAV files (8-bit, 24-bit, float) are
rejected untouched. External 16-bit WAV files outside the recordings folder open and play normally, without appearing
in the takes list or storing markers.

- **WAV**: 16-bit PCM at the recorded sample rate; exports exceeding the 4 GB 32-bit WAV limit are rejected before
  writing.
- **FLAC**: 16-bit lossless compression.
- **MP3**: Constant bitrate at 128, 192, or 320 kbps (`Standard`, `High`, `Maximum` in the Save As dialog) for standard
  MPEG sample rates (8000–48000 Hz). Takes outside valid MP3 rates are rejected upfront; Recorder requests 48 kHz from
  capture devices configured above 48 kHz.

## Features

Select the system default or any specific microphone, record, pause/resume, drop markers during recording or playback,
and stop. Takes appear in the right-hand sidebar newest first; selecting a take draws its interactive waveform for
scrubbing and playback. Save As exports to WAV, FLAC, or MP3 and updates the take's display name. Any take can open in
DotAny Audio (when installed alongside Recorder) or be deleted individually or in bulk with confirmation. Keyboard
shortcuts: `Space` (start/pause/resume/play), `R` (record/stop), `M` (add marker).

## Building

From this directory, with Node.js and stable Rust (MSVC toolchain on Windows):

```powershell
npm ci
npx tauri build --no-bundle
```

This builds the frontend via `node scripts/build.mjs` (using `shared/scripts/build.mjs`, generating `dist/`,
`src/icons.js` from `lucide-static`, and `src/notices.generated.js` via `shared/scripts/notices.mjs` with LAME and
libFLAC license texts pulled from `shared/sound-encode/vendor`), then compiles `dotany-recorder.exe` into
`<CARGO_TARGET_DIR>/release/` (default `src-tauri/target/release/`). `dotany-sound-encode` links libFLAC statically
and builds `libmp3lame.dll` beside the executable; both binaries ship together. macOS `.app` bundles, `Info.plist`,
and `lproj/` localization directories are built by `shared/scripts/mac-release.mjs` and `shared/scripts/mac-plist.mjs`.

## Project Structure

**Rust backend** (`src-tauri/src/`):

- `app.rs`: Tool definition (`TOOL`), per-window open take, active recording state, and Tauri IPC commands.
- `capture.rs`: Microphone capture, lock-free ring buffer, and disk writer thread. `takes.rs`: Recordings folder,
  sidecar JSON metadata, listing, crash recovery, and deletion. `wav.rs`: WAV header serialization, parsing, repair,
  and waveform peak extraction. `encode.rs`: WAV, FLAC, and MP3 export. `stream.rs`: Range streaming over the custom
  `take:` protocol (≤ 8 MB chunks). `mic_mac.rs` (macOS only): Microphone permission request flow.

**Shared crates**:

- `dotany-base` (`../shared/rust`): Window chrome, atomic saves, settings, recent files, fonts, and OS abstractions
  (including `sibling_tool` for launching DotAny Audio).
- `dotany-sound-encode` (`../shared/sound-encode`, shared with Audio): `flac.rs` and `lame.rs` wrappers over vendored
  libFLAC 1.5.0 (statically linked) and LAME 3.100 (dynamically loaded library) under `vendor/`.

**Frontend** (`src/`):

- `main.js`: Window layout, waveform canvas, transport dock, and takes list. `backend.js`: Rust IPC wrappers. `lang/`:
  Tool-specific translations.
- Shared UI from `shared/web` (`@dotany/web/...`): Window chrome, menus, settings, Save As dialog, shortcuts, audio
  feedback, shared translations, and license notices. `shared/web/family.css` loads before `src/styles.css`.

## Architecture

- **Disk-backed from sample zero**: Every take creates a mono 16-bit WAV file immediately in `Music\DotAny Recorder`
  (or `<data>\takes` when `DOTANY_RECORDER_DATA` is set) alongside a JSON sidecar storing display name, start time,
  markers, and recording state. Multi-channel microphones downmix by averaging channels so voices remain centered.
- **Continuous crash-safe flushing**: The audio callback pushes samples into a 2-second lock-free `rtrb` ring buffer. A
  writer thread drains the ring roughly every 10 ms directly to disk, syncing and updating the WAV length header once
  per second. Every ~50 ms (20 Hz), the same thread sends peak bars (1/15 s buckets), input level, and elapsed duration
  to the UI.
- **Playback**: `<audio>` streams only the window's open take over the custom `take:` protocol in range chunks, while
  the waveform renders from peaks computed by Rust on open.
- **Atomic export**: Save As reads the WAV in blocks and writes the chosen format through `atomic_produce` (temp file in
  the target folder, flushed and atomically swapped), prompting before overwriting existing files.

## Safety & Reliability

- **Automatic crash recovery**: On initial scan, any take whose JSON still indicates an active recording is repaired via
  `wav::repair` (recalculating header sizes from actual file length and truncating any odd trailing byte) and flagged as
  recovered. Only Recorder's own 16-bit PCM headers are ever repaired; files currently locked by another running
  instance are skipped. Closing the window or quitting gracefully finalizes any active recording.
- **Explicit error reporting**: Disk write failures halt the take immediately and mark it incomplete without counting
  failed writes. If disk I/O stalls past the 2-second ring buffer, dropped sample counts are tracked and reported on the
  incomplete take. Microphone disconnects finalize and preserve all audio recorded up to that moment.
- **Single-recording lock**: Only one recording runs at a time globally, controlled by the window that started it. On
  Windows, active WAV files open with `FILE_SHARE_READ` only so no other process or window can write to them.
- **Safe deletion**: Deletion is restricted to the recordings folder and refuses to delete an active recording. The WAV
  deletes before its JSON sidecar so a file locked by another process remains visible in the UI rather than turning into
  an orphaned file.
- **Sanitized filenames**: On-disk filenames derive from take names with filesystem-safe escaping and numeric
  deduplication, decoupled from the user-visible display name.

## Platform Notes

- **Windows**: Runs one process per window with a custom title bar (`windows-app-manifest.xml` enables Windows 10/11
  Snap Layouts). Audio capture uses `cpal`.
- **macOS**: Runs as a single multi-window process with a single global recording lock (only the originating window can
  pause, mark, or stop the active recording, while other windows browse, play, export, or delete finished takes). First
  recording triggers the native microphone permission dialog (`mic_mac.rs` with `NSMicrophoneUsageDescription` in
  `Info.plist`) and aborts if denied rather than recording silence. LAME loads from `libmp3lame.dylib` beside the binary
  or in `Contents/Frameworks`. Open file handles on macOS do not block take deletion.
