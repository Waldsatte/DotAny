# DotAny Shared Foundation (`shared/`)

Shared Rust libraries, frontend shell, build scripts, fonts, and starter template used across all DotAny applications.
Each tool is a standalone [Tauri 2](https://tauri.app) app (plain JavaScript bundled with esbuild + Rust backend) built
on this foundation so individual tools only implement their domain workspace, parsers/writers, and save formats. Copy
`starter/` to scaffold a new tool.

## Directory Layout

| Directory | Contents |
| :--- | :--- |
| `rust/` | `dotany-base`: atomic saves, settings, shared recent files, file watcher, shared/system fonts, natural folder ordering, Windows/macOS platform abstraction, window lifecycle, and standard IPC commands |
| `web/` | `@dotany/web`: frontend modules imported via esbuild alias — `shell.js` (`createShell` window chrome from `shell/`), `family.css`, UI components (`parts.js`), i18n (`i18n.js`, `lang/`), themes (`schemes.js`), and license display |
| `scripts/` | `build.mjs` (frontend bundler), `notices.mjs`, `notice-parts.mjs` & `own-licence.mjs` (license notice generator; `notice-parts.mjs` splits notices by target OS), `mac-plist.mjs`, `mac-app.mjs`, `mac-release.mjs` (macOS bundling/packaging), `subset-jp.py` and `subset-cyrillic.py` (Japanese and Cyrillic font subsetting) |
| `fonts/` | Single shared copy of the UI fonts (HarmonyOS Sans SC/TC, Stack Sans, subset Noto Sans JP DotAny, Pretendard, Cyrillic-only Onest DotAny) and their licenses |
| `starter/` | Minimal template app (`DotAny Starter`) implementing the full shell around an empty workspace |
| `table/` | `dotany-table`: CSV/TSV encoding detection, XLSX zip patching, and XLS/XLSB/ODS/FODS/DBF/SQLite readers (shared by Sheets and `dotany-convert`) |
| `picture/` | `dotany-picture`: image sniffing, ICC/EXIF/XMP handling, pixel transforms, and PCX/IFF ILBM decoders (shared by Image and `dotany-convert`) |
| `words/` | `dotany-words`: `.docx` block parser/writer, `.doc`/`.rtf`/`.odt` importers and Markdown notes set as Word documents (shared by Text and `dotany-convert`) |
| `office-lock/` | `dotany-office-lock`: opening and writing password-protected `.docx`/`.xlsx`/`.pptx` files (ECMA-376 Agile and Standard Encryption; writes Agile, AES-256/SHA-512), shared by Text, Sheets, Slides, and the CLI |
| `sound/` | `dotany-sound`: audio sniffing, AU/VOC/G.711/tracker decoding, encoding, resampling, time-stretching, and tag I/O (shared by Audio and `dotany-convert`) |
| `sound-encode/` | `dotany-sound-encode`: LAME 3.100 dynamic library (`libmp3lame`) and embedded libFLAC 1.5.0 encoder (used by Recorder, Audio, and `dotany-convert`) |
| `unpack/` | `dotany-unpack`: streaming archive reader for ZIP, 7z, TAR, gzip/bzip2/xz/zstd, and RAR/LHA/cpio/ar via vendored libarchive (shared by Archive and `dotany-convert`) |
| `repack/` | `dotany-repack`: lossless MKV/AVI-to-MP4 remuxer for macOS WebKit playback (used by Video and Slides) |
| `convert/` | `dotany-convert`: headless batch conversion library used by the hub and CLI (see `convert/README.md`) |
| `upstream-licences/` | License notices for packages copied into generated assets (such as `lucide-static`) |

## What the Foundation Provides

### Rust Backend (`dotany-base`)

- **Window & app bootstrap**: `builder`, `builder_per_window`, and `builder_with` configure a `tauri::Builder` with
  shared fonts, state management, close confirmation hooks, frame theming, and initial window creation. Windows uses a
  frameless window with custom top-bar controls; macOS uses a native overlay title bar with traffic-light buttons.
- **Standard IPC commands (`dotany_base::handler![...]`)**: `set_setting`, `forget_recent`, `can_open`, `pick_open`,
  `pick_save`, `default_folder`, `neighbour`, `close_document`, `keep_mine`, `set_frame`, `window_control`,
  `window_menu`, `set_snap_button`, `set_title`, `window_ready`, `startup_done`, `close_window`, `print_window`,
  `set_menu_words`, `set_edited`, `open_update`, plus job-mode commands (`job_done`, `job_failed`, `job_write`).
  File-scoped commands receive their calling `WebviewWindow` directly from Tauri.
- **Atomic writes (`atomic`)**: `atomic_write` and `atomic_produce` write to a temporary `.~dotany-*` file (ignored by
  the file watcher) in the destination directory, flush to disk (`F_FULLFSYNC` on macOS), and swap atomically
  (`ReplaceFileW` on Windows, preserving attributes, streams, permissions, Finder tags, and creation date). Follows
  symlinks/shortcuts to replace the real target and returns structured `WriteFailure` variants (`readonly`, `locked`,
  `diskfull`, `denied`, `missing`, `other`).
- **Settings & shared state (`settings`, `family`)**: Per-tool settings live in `%APPDATA%\DotAny\<folder>\settings.json`
  (macOS: `~/Library/Application Support/DotAny/<folder>/settings.json`); corrupted files are quarantined as
  `settings.broken.json` rather than overwritten. Shared keys (`dotany-theme`, `dotany-scheme`, `dotany-sound`,
  `dotany-lang`, `dotany-labels`, `dotany-autosave`, `dotany-offline`) and the shared recent-files list (`recents.json`,
  up to 96 entries) live in `%APPDATA%\DotAny\Shared`, synchronized across processes via file locking and watchers.
- **Open-file tracking & watching (`files`, `watcher`)**: Tracks each window's active path and baseline metadata,
  watches parent directories for external saves, emits `file-changed` events, and exposes `unchanged_since_read_in`.
- **Natural folder navigation (`folder`)**: Iterates sibling files in natural human sort order (`2` before `10`,
  case-insensitive) for `neighbour`.
- **System HTTPS client (`net`, feature `net`)**: Uses WinHTTP on Windows and `NSURLSession` on macOS so OS proxies,
  PAC scripts, and enterprise root certificates apply automatically. Redirects are validated hop-by-hop via a caller
  allowlist; Offline Mode (`family::offline`) blocks external hosts immediately.
- **Fonts (`fonts`, `sysfonts`, `fontnames`)**: Serves shared fonts on demand via the `dotfont:` custom protocol without
  retaining them in RAM, enumerates installed system fonts from font headers, and maps missing document fonts to
  installed equivalents.
- **Safety helpers (`limits`, `links`, `crash`, `locks`)**: `limits` bounds untrusted file header allocations against
  actual file size; `links` restricts external browser launches to `http`/`https`; `crash` appends panic backtraces
  (capped at 256 KB) to local `crash.log`; `locks` provides poison-tolerant lock helpers for panic-safe decoding.
- **Shared WebView2 environment (`webview`)**: On Windows, all tools share one WebView2 user-data directory so multiple
  tools reuse the same browser process, recover automatically if WebView2 crashes, and drop background windows into low
  memory mode unless active or playing audio (`app.quiet`).
- **Headless printing & Markdown image helpers (`print_pdf`, `beside`)**: Renders `@media print` layouts to PDF via
  WebView2 / WKWebView and writes extracted images beside Markdown exports.
- **Job mode (`job`, `jobfile`)**: Launching `dotany-<tool> --dotany-job=<job.json>` runs a single headless task for
  `dotany` CLI/MCP without showing a window, touching settings/recents, or exceeding the watchdog timeout.
- **Platform abstraction (`platform`)**: Encapsulates all OS-specific code (atomic replacement, locking, data folders,
  window chrome, menus, browser launch, and `sibling_tool`/`launch`).
- **Tabs (`tabs`, `tabs/half.rs`)**: A tool started by the hub is one tab of the hub's window. It stays its own
  process with its own window; the hub decides which one shows, and the hidden ones keep the same place and size.
  `half.rs` lays two of these windows side by side. Programs talk in JSON messages, over `WM_COPYDATA` on
  Windows and a Unix socket in the user's temporary folder on macOS (`tabs_mac.rs`, `tabs/half_mac.rs`).
  `tabs/common.rs` is what both share.

### Frontend (`@dotany/web`)

- **`createShell(cfg)` (`shell.js`)**: Builds the standard window chrome from modular pieces in `shell/` (`window.js`,
  `state.js`, `side.js`, `save-as.js`, `notices.js`, `leaving.js`, `opening.js`, `file-menu.js`, `rename.js`, `drop.js`,
  `settings.js`, `language.js`, `begin.js`, `morph.js`, `later.js`).
- **The row of tabs (`tabs/tabs.js`, `tabs/tabs.css`)**: Injected before a tab's own scripts, so it is a plain script and
  not a module. Draws the tabs, the look at a tab under the pointer, the card of a tab that was just closed, the places a
  dragged file can go, and the synchronized scrolling of two similar files side by side.
- **UI primitives (`parts.js`)**: Dock controls (`barBtn`, `pill`), sliders, toggle rows, chip pickers, language and
  color-scheme selectors, New File picker (`new-panel.js`), link confirmation dialog (`link-ask.js`), a file's password
  (`password.js`: the open-time prompt and the Save As card's Set Password row), and custom color picker with
  eyedropper (`colour-picker.js`, `colour.js`).
- **Core utilities**: `backend.js`, `shared.js`, `keys.js`, `paths.js`, `fonts.js`, `heavier.js`, `job.js`,
  `job-pages.js`, `sound.js`, `inkfall-input.js`, `core.js`, `gestures.js`, `window-frame.js`, `under-glass.js`,
  `dock-sheet.js` (the strip of choices that rises over a dock's button), `schemes.js`, `i18n.js`, `licences.js`.
- **Stylesheet (`family.css`)**: Loaded first in every tool's bundle; defines all CSS custom properties for colors,
  surfaces, typography, and motion (`--t-1`, `--t-2`, `--t-3`, `--e-out`).

## Usage Example

**Rust (`src-tauri/src/app.rs`)**:

```rust
pub static TOOL: Tool = Tool {
    name: "DotAny Starter",
    folder: "Starter",
    data_env: "DOTANY_STARTER_DATA",
    user_dir: "Documents",
    opens_files: true,
    extensions: &["txt", "md"],
    sniff: any_bytes,
    size: (1180.0, 800.0),
    min_size: (480.0, 420.0),
    on_close: nothing,
};

dotany_base::builder_per_window(&TOOL, FileWindows { forget, extra: dotany_base::no_extra })
    .manage(Docs::default())
    .invoke_handler(dotany_base::handler![open_file, estimate_save, save_file])
    .run_family(tauri::generate_context!())
```

Each command uses `PerWindow<T>` keyed by window label (`opened_in`, `saved_in`, `current_in`), and `forget` releases
per-window state on close. Multi-window single-process apps (Text, Hub) use `builder_with` and `open_document_window`.

**Frontend (`src/main.js` & `scripts/build.mjs`)**:

```js
import { createShell } from '@dotany/web/shell.js';
const shell = createShell({
  name: 'DotAny Starter', icons: LUCIDE, words: WORDS, notices: () => import('./notices.generated.js'),
  formats, formatOf, open, show, clear, dirty, discard, estimate, save, saved,
});
shell.begin();
```

`buildTool({ root, name, icons })` in `shared/scripts/build.mjs` generates `src/icons.js` from `lucide-static`,
regenerates `src/notices.generated.js`, bundles `src/main.js` (plus optional `entries` such as web workers) with
`@dotany/web` aliased to `shared/web`, and prepends `family.css` ahead of `src/styles.css`. Startup parameters arrive
in `window.__DOTANY__`.

## `createShell` Configuration Options

Only `name`, `icons`, `notices`, and `words` are required:

| Option / API | Purpose |
| :--- | :--- |
| `open(path)`, `show(r)`, `clear()`, `cantOpen`, `canOpen(path)` | Document loading, rendering, cleanup, and pre-open validation before unsaved prompts |
| `formats`, `formatOf(doc)`, `save(path, fmt)`, `saved(r, fmt)`, `estimate(fmt)` | Save As card formats, save handler, and size/note estimation |
| `dirty()`, `discard()`, `beforeGuard()`, `beforeSaveAs()` | Unsaved-state tracking and pre-guard commit hooks (such as finishing active edits) |
| `saveInPlace: { save(), auto(), whileDirty }`, `shell.saveReady(on)`, `shell.saveHere(fmt)` | In-place Save (`{Mod+S}`), auto-save integration, and Save As (`{Mod+Shift+S}`) |
| `newFile: { label, run, groups, create }`, `multiWindow: true` | New-file button, menu item, `{Mod+N}`, and type picker |
| `drop(paths)`, `dropLabel()`, `putIn(paths, after)`, `dropTitle`, `fileKind`, `openLabel` | Drag-and-drop handling (`putIn`: files dropped on this window's tab go into the open file), empty-state copy, and open-dialog labels |
| `shell.openFiles(paths)`, `openApart(paths)` | Multi-file opening (first into an empty window, remaining into separate windows) |
| `fullScreen: true`, `alwaysWork: true`, `print()` | Windows `F11` fullscreen, always-visible workspace, and `{Mod+P}` printing |
| `canRename(doc)`, `rename(name)`, `renamed({ path, name })`, `set_rename_hooks` | Inline title-bar file renaming synchronized with watchers and recent lists |
| `count: true`, `shell.setCount(text)` | Optional counter displayed left of Settings when a file is open |
| `oneFormat`, `formatsFor(doc)`, `formatOff(fmt)` | Dynamic Save As format filtering and disabled-format explanations |
| `export: true` / `exported: true` / `status: 'copied'` | Copy/export saves that keep the current document open and skip recent files |
| `liveNote`, `noteAtFoot`, `saveRows`, `saveNote`, `saveLine`, `money(bytes)`, `cardScrolls`, `dimWhileSaving` | Save As card customization and busy-state feedback |
| `askFirst: true`, `shell.retrySaveAs()`, `shell.askEncoding(title, retry)` | Pre-save confirmation prompts (such as UTF-8 re-encoding) |
| `shell.notice(...)`, `noticeKinds`, `shell.showNotice(kind)`, `noticeMoved(on)`, `keptMine()`, `failWords` | Shared top notice banner and external-change recovery hooks |
| `shell.openPop(...)`, `shell.closePop()`, `fileItems(doc)` | Shared popup menus and tool-specific File menu entries |
| `shell.settingRow(...)`, `shell.settingsPage(...)`, `licence`, `licences` | Custom Settings controls, pages, and license-list metadata |
| `sideMorph: true`, `focus()`, `editors`, `textMenus`, `keys(e)`, `beforeShow()`, `taking()`, `startup()` | Side-panel transitions, focus restoration, shortcut dispatch, and boot synchronization |

## Conventions & Guarantees

- **Atomic saving**: Always write via `atomic_write` / `atomic_produce` and call `saved_in` (skip `saved_in` for
  exports). On failure, return `{ status: 'failed', kind, detail }` and preserve all in-memory edits.
- **Browser hardening**: Native WebView context menus (except inside editable text inputs) and browser shortcuts (`F5`,
  `Ctrl+R`, `Ctrl+F`, `Ctrl+P`) are intercepted so the UI cannot accidentally reload over unsaved work.
- **Panic & mutex safety**: Release binaries keep `panic = "unwind"`. Async Tauri commands and spawned threads unwind
  cleanly and log to `crash.log`; synchronous main-thread commands cannot unwind across WebView callbacks and abort
  instead. Locks held during parsing/encoding use `dotany_base::lock` (`read_lock`/`write_lock`) and mutate state via
  atomic swaps after decoding so panics never leave corrupted or poisoned state.
- **Per-window model**: macOS runs one process per tool with multiple cascaded windows; Windows runs one process per
  window (except Text and Hub). Tools using `builder_per_window` and `PerWindow<T>` support both seamlessly.

## Localization (`i18n`)

Simplified Chinese strings in source code act as translation keys. Each of the other 15 shipped languages (`繁體中文`,
`English`, `日本語`, `한국어`, `Español`, `Português`, `Français`, `Deutsch`, `Italiano`, `Polski`, `Русский`,
`Українська`, `Türkçe`, `Bahasa Indonesia`, `Tiếng Việt`) maps keys in `shared/web/lang/<code>.json` and each tool's
`src/lang/<code>.json`. Non-Chinese/English tables lazy-load on first selection.

- Shortcut placeholders: `T('另存为 · {Mod+S}')`
- ICU plurals: `T('删除全部 {n} 段录音？', { n })` -> `{n, plural, one {# recording} other {# recordings}}`
- Context disambiguation: `T('关闭::混响')` (strips `::...` in Chinese)
- Locale formatting: `num(n)`, `size(bytes)`, `date(d, options)` via `Intl`

Missing keys fall back to English, then Chinese. To add a language, register it in `LANGS` (`web/i18n.js`) and provide
matching JSON tables in `shared/web/lang/` and each tool's `src/lang/`.

## macOS Support

Platform-specific Rust lives under `cfg(target_os = "macos")` and JS checks `platform === 'mac'`. Targets Apple silicon,
macOS 13+:

- Native overlay title bar with traffic-light spacing managed by `web/window-frame.js`, standard macOS menu bar
  translated via `set_menu_words`, `NSWindow` document-edited dot (`set_edited`), `representedURL`, and window-size
  persistence (`window-size` in settings).
- Files arrive via `RunEvent::Opened` (cascading new windows or focusing already-open files); closing the last window
  keeps the app alive until `⌘Q`.
- Uses `⌘` modifier mappings, trackpad pinch/rotate/smart-zoom (`web/gestures.js`), WKWebView native printing
  (`mac_print.rs`), Finder Quick Actions (`quickaction.rs`), and shared fonts from `DotAny.app/Contents/Resources/fonts`.
- `scripts/mac-plist.mjs` generates `Info.plist` and `lproj/` from `installer/payload.json`; `scripts/mac-release.mjs`
  produces signed/notarized `.app` bundles, `DotAny.dmg`, and `DotAny-mac.zip`.

## Environment Variables (Development & Testing)

End users do not need to set any environment variables. Test-hook variables that expose debugging ports or override
dialogs are compiled only in debug builds or `--features test-hooks` (`dotany_base::TEST_BUILD`) and are ignored in
release builds:

- **Test automation (`TEST_BUILD` only)**: `DOTANY_TEST`, `DOTANY_DEBUG_PORT` (Windows WebView2 DevTools),
  `DOTANY_TEST_PORT` / `DOTANY_TEST_TOKEN` (macOS loopback DevTools bridge with Origin/Host checks),
  `DOTANY_TEST_PICK_OPEN` / `DOTANY_TEST_PICK_SAVE`, `DOTANY_UPDATE_TEST_KEY`.
- **Storage & binary paths**: `DOTANY_<TOOL>_DATA`, `DOTANY_FAMILY_DATA`, `DOTANY_WEBVIEW_DATA`, `DOTANY_FONTS_DIR`,
  `DOTANY_HUB_TOOLS_DIR`, `DOTANY_BUILD`, `DOTANY_NO_FONTS=1`.
- **Registry/service isolation**: `DOTANY_HUB_RUN_KEY`, `DOTANY_HUB_SHELL_ROOT`, `DOTANY_HUB_ASSOC_ROOT`,
  `DOTANY_ARCHIVE_SHELL_ROOT`, `DOTANY_TEST_SERVICES_DIR`, `DOTANY_SETUP_ROOT`, `DOTANY_SETUP_START_MENU`,
  `DOTANY_SETUP_APPDATA`, `DOTANY_SETUP_HIVE`.
- **Diagnostics & fault injection**: `DOTANY_TEST_LINKS`, `DOTANY_MEASURE`, `DOTANY_REST_AFTER_MS`,
  `DOTANY_TEST_PANIC`, `DOTANY_TEST_NO_MEDIA_FOUNDATION`, `DOTANY_TEST_TAP`, `DOTANY_TEST_FAIL_WRITE`, `DOTANY_NOGL`,
  `DOTANY_RECORDER_TEST_*`, `DOTANY_VIDEO_TEST_STILL`, `DOTANY_VIDEO_FAIL_WRITE`, `DOTANY_TEST_SCREENS`,
  `DOTANY_UPDATE_URL`, `DOTANY_UPDATE_LAUNCHED`, `DOTANY_UPDATE_FIRST_MS`, `DOTANY_FEEDBACK_URL`,
  `DOTANY_TEST_FIRST_START`, `DOTANY_TEST_AT_LOGIN`, `DOTANY_SETUP_*`, `DOTANY_PDF_PLAN`, `DOTANY_FEEDBACK_HTTPS`.

## Building & Licensing

`shared/` has no `package.json` of its own; each tool installs `esbuild` and `lucide-static` and builds from its own
folder. Run `cargo test` in `shared/rust/` for unit tests.

The code in `shared/` is MIT-licensed (see root `LICENSE`), except the libraries under each `vendor/` folder, which
keep their own licenses (see root `THIRD_PARTY_NOTICES.md`). Bundled font licenses sit beside each font under `fonts/`,
and `scripts/notices.mjs` collects every compiled crate and npm package license (including MPL-2.0 source URLs) into
each app's About › Licenses & Credits view.
