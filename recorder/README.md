# DotAny Recorder — Crash-Safe Local Audio Recorder (WAV, FLAC, MP3)

> Part of [DotAny](../README.md) · [Website & Live Demo](https://dotany.app/) · [Download](https://github.com/Waldsatte/DotAny/releases)

DotAny Recorder records what programs play, the whole computer, and the microphone, any of them together, with
pause/resume and markers, streaming samples continuously to disk so crashes lose almost nothing. It plays recordings
back, exports copies as WAV, FLAC, or MP3, and can hand off any take to DotAny Audio for editing, where the computer's
sound and the microphone's can still be balanced. It is a [Tauri 2](https://tauri.app) app with a plain JavaScript frontend in
`src/` (bundled with esbuild) and a Rust backend in `src-tauri/` for Windows (WebView2) and Apple silicon macOS.

## Supported Formats

| Format | Records | Opens | Saves As |
| :--- | :--- | :--- | :--- |
| WAV (16-bit PCM, mono/stereo, 8–192 kHz) | Yes (stereo; 48 kHz on Windows, the microphone's rate on macOS) | Yes (16-bit PCM WAV only) | WAV, FLAC, MP3 |

Format detection inspects magic bytes rather than extensions: non-16-bit PCM WAV files (8-bit, 24-bit, float) are
rejected untouched. External 16-bit WAV files outside the recordings folder open and play normally, without appearing
in the takes list or storing markers.

- **WAV**: 16-bit PCM at the recorded sample rate; exports exceeding the 4 GB 32-bit WAV limit are rejected before
  writing.
- **FLAC**: 16-bit lossless compression.
- **MP3**: Constant bitrate at 128, 192, or 320 kbps (`Standard`, `High`, `Maximum` in the Save As dialog) for standard
  MPEG sample rates (8000–48000 Hz). Takes outside valid MP3 rates are rejected upfront.

## Features

- **Sources**: every program with sound, the entire computer, and the microphone, one row each with its own live line.
  Any number can be lit, before or during a recording. Programs playing now come first. Recording programs or the
  computer needs Windows 10 version 2004 or later; elsewhere only the microphone is offered.
- **Recording**: pause/resume and markers, which can carry a note and be jumped to.
- **Playback**: scrubbing, 10-second skips, and speeds from 0.5× to 2×. A take of both the computer and the microphone
  shows a line for each, and either can be muted while listening.
- **Recordings list**: newest first, with search over names and notes, renaming in place, deletion to the Recycle Bin
  (Trash on macOS), and dragging a take's file out of the window.
- **Save As and Audio**: Save As exports to WAV, FLAC, or MP3. Any take can open in DotAny Audio when it is installed
  alongside Recorder.

Keyboard shortcuts: `Space` (start/pause/resume/play), `R` (record/stop), `M` (add marker), `←`/`→` (skip 10 seconds),
`F2` (rename), `Delete`.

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
- `encode.rs`: WAV, FLAC, and MP3 export. `stream.rs`: Range streaming over the custom `take:` protocol (≤ 8 MB
  chunks). `dragout.rs`: Dragging a take's file out of the window. `mic_mac.rs` (macOS only): Microphone permission
  request flow.

**Recording engine** (`engine/`, a crate without Tauri):

- `windows.rs`: WASAPI capture of programs, the computer, and microphones, and the volume mixer's list of programs and
  their levels. `other.rs`: Microphone capture through `cpal` elsewhere. `stream.rs`: One source's thread and ring buffer.
- `mix.rs`: Brings several sources to one clock and adds them up. `record.rs`: The recording thread, which writes to
  disk. `watch.rs`: What can be recorded now and how loud each source is.
- `takes.rs`: Recordings folder, sidecar JSON metadata, listing, renaming, crash recovery, and deletion. `wav.rs`: WAV
  headers, repair, and waveform peaks.

**Shared crates**:

- `dotany-base` (`../shared/rust`): Window chrome, atomic saves, settings, recent files, fonts, and OS abstractions
  (including `sibling_tool` for launching DotAny Audio).
- `dotany-sound-encode` (`../shared/sound-encode`, shared with Audio): `flac.rs` and `lame.rs` wrappers over vendored
  libFLAC 1.5.0 (statically linked) and LAME 3.100 (dynamically loaded library) under `vendor/`.

**Frontend** (`src/`):

- `main.js`: Window layout, source and waveform lines, transport dock, and takes list. `ears.js`: The sources' recent
  levels, as the lines draw them. `backend.js`: Rust IPC wrappers. `lang/`: Tool-specific translations.
- Shared UI from `shared/web` (`@dotany/web/...`): Window chrome, menus, settings, Save As dialog, shortcuts, audio
  feedback, shared translations, and license notices. `shared/web/family.css` loads before `src/styles.css`.

## Architecture

- **Disk-backed from sample zero**: Every take creates a stereo 16-bit WAV file immediately in `Music\DotAny Recorder`
  (or `<data>\takes` when `DOTANY_RECORDER_DATA` is set) alongside a JSON sidecar storing its start time, sources,
  markers, and recording state. Multi-channel microphones downmix by averaging channels so voices remain centered.
- **Programs and the computer**: Captured with Windows process loopback: a program is its process and everything it
  started; the computer is everything except Recorder's own processes. Neither depends on the output device.
- **One clock for several sources**: Audio devices drift apart over time. One source leads and is written sample for
  sample; the others follow about 40 ms behind, resampled by a hair to stay there. While no source gives any sound, the
  computer's clock counts silence. Sums near full scale bend softly instead of clipping.
- **Separate tracks**: When the computer (or a program) and the microphone are both recorded, each is also written by
  itself to `Tracks\<name> - Computer.wav` and `Tracks\<name> - Microphone.wav` beside the take. DotAny Audio looks for
  exactly these names. If only one of the two was ever lit, they are removed when the recording ends.
- **Continuous crash-safe flushing**: Each source pushes samples into a 2-second lock-free `rtrb` ring buffer. The
  recording thread drains the rings roughly every 10 ms directly to disk, syncing and updating the WAV length header
  once per second. Every ~30 ms, the same thread sends the line's new bars and elapsed duration to the UI.
- **Levels before recording**: Programs' and the computer's levels come from the meters Windows keeps for its volume
  mixer, so nothing is captured to show them. The microphone has to be open to show its level, so it is open only while
  it is lit.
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
  incomplete take. When the microphone disconnects, the other sources go on recording; if there are none, the take is
  finalized with all audio recorded up to that moment.
- **Single-recording lock**: Only one recording runs at a time globally, controlled by the window that started it. On
  Windows, active WAV files open with `FILE_SHARE_READ` only so no other process or window can write to them.
- **Safe deletion**: Deletion moves files to the Recycle Bin, is restricted to the recordings folder, and refuses to
  delete an active recording. The WAV goes before its JSON sidecar and tracks so a file locked by another process remains
  visible in the UI rather than turning into an orphaned file.
- **Renaming**: Renaming a take renames its file, sidecar, and tracks together; a name already in use is refused.

## Platform Notes

- **Windows**: Runs one process per window with a custom title bar (`windows-app-manifest.xml` enables Windows 10/11
  Snap Layouts). Audio capture uses WASAPI.
- **macOS**: Runs as a single multi-window process with a single global recording lock (only the originating window can
  pause, mark, or stop the active recording, while other windows browse, play, export, or delete finished takes). First
  recording triggers the native microphone permission dialog (`mic_mac.rs` with `NSMicrophoneUsageDescription` in
  `Info.plist`) and aborts if denied rather than recording silence. LAME loads from `libmp3lame.dylib` beside the binary
  or in `Contents/Frameworks`. Open file handles on macOS do not block take deletion.
