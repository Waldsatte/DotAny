# DotAny Audio — Non-Destructive Audio Editor, Normalizer & Converter

> Part of [DotAny](../README.md) · [Website & Live Demo](https://dotany.app/) · [Download](https://github.com/Waldsatte/DotAny/releases)

DotAny Audio opens audio files, renders waveforms, performs non-destructive trimming and processing (gain, loudness
normalization, fades, reverb), edits tags and cover art, and exports to MP3, FLAC, WAV, AIFF, or Ogg Vorbis. The
original file stays untouched until you save. It is a [Tauri 2](https://tauri.app) app with a plain JavaScript frontend
in `src/` (bundled with esbuild) and a Rust backend in `src-tauri/` for Windows (WebView2) and Apple silicon macOS.

## Supported Formats

Format detection inspects magic bytes rather than file extensions.

| Format | Opens | Saves As |
| :--- | :--- | :--- |
| MP3 (Layer III) | Yes | MP3, FLAC, WAV, AIFF, Ogg Vorbis |
| FLAC | Yes | Same five formats |
| WAV (8/16/24/32-bit int, 32/64-bit float, A-law, μ-law) | Yes | Same five formats |
| AIFF, uncompressed AIFC | Yes | Same five formats |
| Ogg Vorbis (`.ogg`, `.oga`) | Yes | Same five formats |
| M4A (AAC, HE-AAC, ALAC; audio-only MP4) | Yes (via OS decoder) | New file in any of the five formats |
| Tracker modules (MOD, XM, S3M, IT) | Yes (single pass, read-only) | New file in any of the five formats |
| AU (`.au`, `.snd`), VOC (PCM, G.711) | Yes (read-only) | New file in any of the five formats |

Raw AAC (ADTS), Opus (including in Ogg or MP4), WMA, MP1, MP2, AC-3, DTS, ADPCM, FLAC-in-MP4, MP4 files with video
tracks, and any other unlisted formats are rejected with a clear notice, even if renamed. No decoders for them are
compiled in; `scripts/check-deps.mjs` runs on every build and fails if any unauthorized crate, Symphonia feature, or
vendored codec enters the build.

## Features

- **Waveform & non-destructive cuts**: View full or zoomed waveforms, select ranges, trim to selection, delete or
  reverse a range (or reverse the whole track), with 60-step undo/redo.
- **Playback & folder navigation**: Play/pause, seek ±5 s with arrow keys, step to previous/next audio file in the
  folder, and auto-advance alphabetically through the folder when a track finishes. Listening volume and mute (↑/↓, M)
  and listening speed (0.5×–2×, pitch kept) affect the speakers only, never the saved file; the volume is remembered.
- **Audio processing**: Gain (±12 dB), ITU-R BS.1770 loudness normalization, speed change with pitch kept (0.5×–2×),
  fade-in/fade-out (up to 10 s each), and room/hall reverb with adjustable wet mix. Playback and export share the exact
  same DSP pipeline.
- **Metadata & export**: Edit title, artist, album, and cover art (JPEG or PNG); choose output format and bitrate
  (MP3/Vorbis). The Save As dialog previews the exact export behavior and estimated file size before writing.

## Building

From this directory, with Node.js and stable Rust (MSVC toolchain on Windows):

```powershell
npm ci
npx tauri build --no-bundle
```

This runs `node scripts/check-deps.mjs` (also runnable standalone), builds the frontend via `node scripts/build.mjs`
(using `shared/scripts/build.mjs`, generating `dist/`, `src/icons.js` from `lucide-static`, and
`src/notices.generated.js` via `shared/scripts/notices.mjs`), and compiles `dotany-audio.exe` into
`<CARGO_TARGET_DIR>/release/` (default `src-tauri/target/release/`). On Windows, `libmp3lame.dll` builds alongside the
executable and ships with it (see **MP3 and LAME** below). macOS `.app` bundles, `Info.plist`, and `lproj/`
localization directories are built by `shared/scripts/mac-release.mjs` and `shared/scripts/mac-plist.mjs`.

## Project Structure

**Rust backend** (`src-tauri/src/`):

- `app.rs`: Tool definition (`TOOL`), per-window audio state, and Tauri IPC commands.
- `decode.rs`: Decodes input files to PCM samples. `store.rs`: In-memory or memory-mapped temp-file sample storage,
  computing waveform peaks and loudness blocks during decode.
- `fx.rs`: Non-destructive edit recipe and unified DSP pipeline (spans, fades, gain, reverb). `engine.rs`: Real-time
  playback engine. `export.rs`: Export routing and size estimation.
- `platform/`: OS-specific M4A decoding behind a shared interface — `media_foundation.rs` (Windows Media Foundation)
  and `macos.rs` (macOS AudioToolbox).
- `parts.rs`: Finds the separate computer and microphone tracks DotAny Recorder keeps beside a recording.

**Shared crates**:

- `dotany-sound` (`../shared/sound`, shared with Hub's batch converter): `formats.rs` (magic-byte sniffing and
  rejections), `oldsound.rs` (AU/VOC/G.711), `module.rs` (tracker modules via vendored libopenmpt in
  `shared/sound/vendor/`), `encode.rs`, `rate.rs` (resampling), `stretch.rs` (WSOLA time-stretching with pitch kept), and `tags.rs` (metadata and
  cover art). Re-exported by
  `src-tauri/src/lib.rs` as `crate::formats`, etc.
- `dotany-sound-encode` (`../shared/sound-encode`, shared with Recorder): `flac.rs` and `lame.rs` bindings, with
  vendored LAME and libFLAC C sources under `vendor/`.
- `dotany-base` (`../shared/rust`): Window chrome, atomic saves, settings, recent files, file watching, fonts, and OS
  abstractions.

**Frontend** (`src/`):

- `main.js`: Waveform canvas, range editing, transport dock, adjustment and metadata panels, and Save As options.
  `player.js`: Frontend playback controller. `backend.js`: Rust IPC wrappers. `i18n.js` & `lang/`: Tool-specific
  translations.
- Shared UI from `shared/web` (`@dotany/web/...`): Window chrome, menus, settings, Save As dialog, fonts, shortcuts,
  trackpad gestures, audio feedback, shared translations, and license notices. `shared/web/family.css` loads before
  `src/styles.css`.

## Architecture

- **Immutable decoded store**: Input files decode once to 32-bit float PCM. Up to 512 MB stay in RAM; larger tracks
  spill to a memory-mapped temp file under the app data directory, deleted on close (and swept on next launch after an
  unclean exit). The source file is never re-read except for byte-copy saves.
- **Recipe-based editing**: The frontend holds an edit recipe (active spans, gain, normalization, speed, fades,
  reverb). Cuts simply update span ranges, and a reversed range is a span written backwards (start > end), making trims
  and reversals instantaneous regardless of track length and undo/redo trivial. Speed is applied right after the spans,
  so fades and reverb are timed on the result. Dirty state
  compares the recipe against disk state, so undoing back clears the unsaved indicator.
- **Unified DSP & peak rendering**: `fx.rs` drives both speaker playback and file export. Rust computes multi-scale
  waveform peak summaries (at 256, 4096, and 65536 frames); gain and fades apply client-side on the peaks so dragging
  sliders requires zero backend round-trips.
- **Playback engine**: A worker thread reads the store, runs `fx.rs`, applies the listening speed (the same WSOLA
  stretch), resamples to the output device rate, and maintains a 60 ms ring buffer feeding the `cpal` audio callback,
  which applies the listening volume with a short ramp. Seeks ramp over 128 samples to prevent clicks. The device
  closes after 3 s of silence so subsequent playback picks up any default-device change; if an active device disconnects
  mid-playback, playback seamlessly migrates to the new default device.
- **Recordings with two tracks**: A take DotAny Recorder made of the computer and the microphone together has each track
  in a `Tracks` folder beside it. When both are there and really add up to the opened file, the adjustment panel offers
  a volume for each (down to silence). At 0 dB the opened file itself is used; saving writes one mixed file.
- **Click-free cuts**: Internal splice boundaries cross-fade over 2.5 ms; all audio outside those edges is sample-exact.
- **Reverb**: Convolution with seeded decaying noise impulses (0.7 s room, 2.8 s hall), energy-normalized across lengths
  and mixed via the wet-level slider. Stereo inputs receive decorrelated L/R impulses; mono inputs stay mono. A limiter
  caps combined dry+wet output at 0.98 full scale (~100 ms release). Deterministic seeding guarantees reproducible exports,
  and exported files include the full reverb tail so saved output matches playback.
- **Loudness normalization**: Measures integrated loudness per ITU-R BS.1770 with gating, targeting -16 LUFS while peak-
  limiting at 0.98 full scale. Per-100 ms energy blocks are cached during decode so normalization recalculates
  immediately after cuts.

## Safety & Design Details

- **Strict format & codec boundaries**: `shared/sound/src/formats.rs` sniffs file headers (walking MP4 box trees to the
  `moov` box at either end) so rejected files report as unsupported rather than damaged. Symphonia is compiled with
  only `mp3 flac ogg vorbis pcm wav aiff`; AU/VOC/G.711 use `oldsound.rs`, tracker modules use minimal libopenmpt, and
  M4A uses OS decoders.
- **M4A read-only policy (`platform/`)**: Audio-only MP4/M4A files (AAC, ALAC) decode via OS codecs into the standard
  32-bit float store. On Windows, Media Foundation priming/padding samples are trimmed using the MP4 edit list; on
  macOS, AudioToolbox trims them automatically. ALAC is recognized as lossless (exporting to FLAC does not warn about
  upconverting). Media Foundation loads dynamically at runtime so Windows N editions still launch and report the missing
  Media Feature Pack cleanly. Rust refuses to write M4A or overwrite an M4A source; Save As defaults to MP3 as a new
  file while carrying tags over.
- **Three-tier export routing (`export.rs`)**:

| Route | Trigger | Behavior |
| :--- | :--- | :--- |
| Copy | Same format, unmodified audio & tags, no quality override | Byte-for-byte copy (no-op if saving to self) |
| Retag | Same format, unmodified audio, edited tags or cover | Copies file to temp path and updates tags only; audio frames are untouched |
| Encode | Any audio edit, format change, or quality override | Encodes from the original decoded samples, preventing generational loss |

  All routes write atomically via a temp file in the target directory, flushing before swap, and prompt before
  overwriting existing files.
- **Quality & sample format rules**: Bitrate presets are 128 / 192 / 320 kbps for MP3 and 112 / 192 / 320 kbps for
  Vorbis. No bitrate is preselected for unchanged files (avoiding accidental re-encoding); once audio or format changes,
  192 kbps becomes the default and a status line explains any quality or bit-depth trade-off. 16-bit and 24-bit PCM stay
  bit-exact in FLAC/WAV/AIFF; 8-bit promotes to 16-bit; deeper/float sources quantize to 24-bit (with notice); lossy
  sources export as 16-bit without dithering. MP3 inputs above 48 kHz or >2 channels resample/downmix with notice. WAV
  and AIFF exports exceeding the 4 GB 32-bit header limit are refused before writing.
- **Metadata tags**: Handled via `lofty` (ID3v2.3 for ID3 formats). Re-encoded outputs preserve all primary source tags;
  filename-derived placeholder titles are not written unless explicitly edited. Legacy ID3v1 tags are updated or dropped
  if fields cannot be represented.
- **Post-save state & external edits**: After saving, the window retargets to the saved file while retaining the
  original decoded samples in memory. If another app modifies the file on disk, an inline banner appears; choosing
  "Keep" marks the file detached so subsequent saves re-encode rather than byte-copying from stale data. Copy saves
  also verify source size and mtime first.
- **MP3 and LAME (LGPL compliance)**: LAME (`shared/sound-encode/vendor/lame-3.100`) compiles as a separate shared
  library (`libmp3lame.dll` on Windows; `libmp3lame.dylib` inside `Contents/Frameworks` on macOS), loaded dynamically on
  first MP3 export so users can swap in their own build. LAME's decoder (`mpglib`, `mpglib_interface.c`) is stripped and
  `HAVE_MPGLIB` is never defined (enforced by `check-deps.mjs`). The in-app License page lists LAME's LGPL terms, source
  location, and library replacement instructions. libFLAC (BSD, `shared/sound-encode/vendor/flac`), `vorbis_rs` (BSD),
  and minimal libopenmpt (BSD, `shared/sound/vendor/libopenmpt`) are statically linked.

## Platform Notes

- **Windows**: Runs one process per audio window with a custom title bar. `windows-app-manifest.xml` requests Common
  Controls v6 (used by the cover-art file picker) and declares Windows 10/11 compatibility for Snap Layouts over the
  maximize button. M4A decodes via Media Foundation; output uses WASAPI.
- **macOS**: Runs as a single multi-window process where each window plays independently. M4A decodes via AudioToolbox
  `ExtAudioFile` (always available, so failures indicate corrupted files rather than missing OS components). Trackpad
  gestures support two-finger horizontal scrolling and pinch-to-zoom on zoomed waveforms. `Info.plist` registers Ogg,
  tracker modules, AU, and VOC as default types and MP3, FLAC, WAV, AIFF, and M4A as secondary types. Output uses Core
  Audio.
