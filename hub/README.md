# DotAny Hub

DotAny (`hub/`) is the launcher and management hub for the suite. It lists recently opened files across all tools,
launches the appropriate tool to open or create documents, runs offline batch format conversion, manages tool
installation and updates, and configures default apps. Double-clicking a file in File Explorer or Finder still launches
the target tool directly without routing through the hub.

It is a [Tauri 2](https://tauri.app) desktop app with a plain JavaScript frontend in `src/` (bundled with esbuild) and a
Rust backend in `src-tauri/`. It runs on Windows (Microsoft Edge WebView2) and Apple silicon macOS (`dotany.exe` on
Windows, `DotAny.app` on macOS).

## File Routing & Default Apps Table

Each tool is identified by a key in `FAMILY` (`src-tauri/src/app.rs`). Dropping or picking a file routes to the first
tool listing its extension (checking primary formats first, then extended formats). Clicking an entry in Recent opens it
in whichever tool opened it last.

| Tool | Key | Primary Formats on the Default Apps Page |
| :--- | :--- | :--- |
| Text | `text` | docx, doc, rtf, odt, md, txt, json, srt |
| Image | `image` | png, jpg, jpeg, webp, gif, svg, bmp, tiff, ico |
| Video | `video` | mp4, mkv, mov, webm, avi, wmv |
| Audio | `audio` | mp3, flac, wav, aiff, ogg, m4a |
| PDF | `pdf` | pdf |
| Archive | `archive` | zip, 7z, rar, tar, gz |
| Sheets | `sheets` | xlsx, csv, tsv, xls, ods |
| Slides | `slides` | pptx, ppsx, potx |
| Books | `books` | epub, fb2, cbz, djvu, mobi |
| 3D | `model` | glb, gltf, obj, stl, fbx, 3mf |
| Molecule | `molecule` | pdb, cif, sdf, mol, mol2, xyz, cdxml |
| Academic | `academic` | tex, typ, bib |
| Recorder | `recorder` | none (records audio; does not register file open associations) |

## Features

- **Home**: Drop files to open them in their corresponding tool (when multiple files are dropped, the first opens).
  Create new files (document, paper, spreadsheet, archive, recording, code, subtitle) via a searchable picker. Browse
  the shared recent-files list written by all tools, narrow it to one kind of file, remove a single entry (the button on
  its row, or Delete) or clear the list, with one-click Convert actions where supported.
- **Convert**: Drop files or invoke **Convert with DotAny** from the OS context menu to batch-convert locally via
  `dotany-convert` (`../shared/convert`). Outputs are written beside the originals with conflict-free names; source
  files are never overwritten. Multiple files selected in a single context-menu invocation are coalesced into one
  converter window.
- **Tools**: View installed tools and their versions, check for updates, install missing tools on Windows, and trigger
  updates.
- **Default Apps**: Inspect current file associations per tool. On Windows, opens Windows Settings directly to the
  tool's Default Apps entry. On macOS, sets associations directly via Launch Services and remembers previous defaults
  for restoration.
- **Broadcast**: Short announcements from DotAny, one card each with a picture, newest first, in the interface language
  (falling back to English, then Chinese). Each can carry emoji reactions and, sometimes, a poll with two to four
  options; results show after voting, and a vote can be changed until the poll closes. A count beside Broadcast shows
  how many are new.
- **Tabs**: Files open as tabs in DotAny's window, each in its own tool, also when they are opened from File Explorer
  or Finder. A tab can be dragged out into a window of its own, or to a side of the window to show two files side by
  side; a tab that was just closed can be brought back for a few seconds. On by default; Settings turns it off, and every
  file then has its own window.
- **Settings**: Configure launch at login, tabs, OS context menu / Finder Quick Action integration, automatic update
  downloads, theme and color scheme, interface sounds, display language, and Offline Mode (shared across the entire
  suite).
- **Contact Us**: Displays the support email with a copy button and a feedback form that posts to `dotany.app` only
  when you click Send.

## Building

From this directory, with Node.js and stable Rust (MSVC toolchain on Windows):

```powershell
npm ci
npx tauri build --no-bundle
```

This runs `node scripts/build.mjs` (generating `dist/`, `src/icons.js`, and `src/notices.generated.js` including
licenses for the converter's C libraries) and compiles `dotany.exe` into `release/` under `CARGO_TARGET_DIR` (or
`src-tauri/target`). Building `dotany-sound-encode` also emits `libmp3lame.dll` beside `dotany.exe`; MP3 conversion
requires that DLL at runtime.

Run `cargo test` in `src-tauri/` to execute unit tests covering signature verification, SHA-256 checks, update mirror
fallback order, and feedback submission against local loopback servers.

## Code Layout

- **Rust backend (`src-tauri/src/`)**:
  - `app.rs`: `FAMILY` definitions, main and converter window setup, Tauri IPC commands, system settings, and update
    state.
  - `update.rs`: release checking, signature/hash verification, mirror fallback, and download/launch flow over
    `dotany_base::net`.
  - `feedback.rs`: Contact Us submission and local draft persistence.
  - `notice.rs`: the Broadcast page: fetching and checking the list, sending reactions and votes, and what this computer keeps
    (`notices/feed.json`, `notices/mine.json`).
  - `convert.rs`: maps frontend options to `dotany-convert` calls.
  - `tabs.rs`: the list of tabs and what each window does: which one shows, two side by side, dragging, closing and
    bringing back, and the tools kept ready for the next file. `tabs/windows.rs` and
    `tabs/macos.rs` hold what differs per system. The tools' side of it is `../shared/rust/src/tabs.rs`
    (`tabs_mac.rs` on macOS).
  - `system/windows.rs` & `system/macos.rs`: OS integration (registry, single-instance mutex, PE version resources,
    login items, Finder Quick Actions, Launch Services, `Info.plist` version lookup, and running-process detection).
- **Frontend (`src/`)**:
  - `main.js`: Home, Convert, Tools, Default Apps, Broadcast, Settings, and Contact views.
  - `emoji/`: the Broadcast page's emoji pictures (Twemoji, CC-BY 4.0), made into `emoji.js` by `scripts/build.mjs`.
  - `backend.js`: IPC wrappers for Rust commands.
  - `lang/`: hub-specific translations merged with `@dotany/web`.
  - `styles.css`: hub-specific styles layered over `shared/web/family.css`.
- **Shared dependencies**: `dotany-base` (`../shared/rust`), `dotany-convert` (`../shared/convert`), and `@dotany/web`
  (`../shared/web`).

## Architecture & Implementation Details

- **Tool discovery and launch**: Tools live beside the hub (`dotany-<key>.exe` on Windows, sibling `.app` bundles on
  macOS). Versions are read from PE version resources or `Info.plist`. Opening a file launches the tool with the file
  path (via `open` on macOS so running instances reuse themselves); creating a new file passes `--new=<ext>` (or opens
  `dotany-<tool>://new?format=<ext>` on macOS).
- **Tabs**: Every tab is its tool's own process with its own window, so a tool that crashes or hangs takes no other file
  with it. The windows of a group share one place and size, and only the one in front (or two, side by side) shows. When
  the hub itself goes, each file stays open in a window of its own. A tool started by File Explorer or Finder with a file
  hands it to the hub (starting it if needed) and ends. Closing the window closes the tabs one after another, each asking about
  unsaved work, and leaves DotAny in the notification area (in the Dock on macOS). On macOS the tools in tabs have no Dock
  icon or menu bar of their own: DotAny's shows, and passes what is chosen there to the tab in front.
- **Single instance**: On Windows, a per-data-dir mutex enforces one hub instance; secondary launches write arguments
  (`--convert` and file paths) to an inbox directory and wake the primary instance. `--autostart` initializes the hub
  in the background without showing a window. On macOS, AppKit maintains a single `DotAny.app` process.
- **Shared recent files**: Stored in `recents.json` inside the shared data directory; tools append entries under a file
  lock and the hub incrementally updates changed rows. The list holds 200 files; past that, the tool with the most
  entries gives up its oldest, so one tool cannot push the others' files off it.

### Update Pipeline & Verification

- **Mirrors**: Releases are hosted at `https://dotany.app/releases/latest/` first and
  `https://github.com/Waldsatte/DotAny/releases/latest/download/` second (for better reachability in mainland China).
  Both mirrors undergo identical cryptographic verification. Primary-mirror timeouts are short (5 s connect / 10 s idle)
  so fallback is fast; the last mirror and installer downloads use longer timeouts (15 s / 30 s).
- **Verification order**:
  1. Verify the Ed25519 minisign signature (`SHA256SUMS.txt.sig`) on `SHA256SUMS.txt` against hardcoded `TRUSTED_KEYS`
     (private signing keys are kept offline outside GitHub and CI).
  2. Verify `manifest.json` SHA-256 against `SHA256SUMS.txt`.
  3. Reject any release where any installed component would be downgraded.
  4. Verify `DotAny-Setup.exe` (or `DotAny-mac.zip`) SHA-256 against `SHA256SUMS.txt`.
  If any step fails, the next mirror is tried from step 1.
- **Lagging-mirror defense**: If the first mirror reports no newer version, the hub still briefly checks the next mirror
  so a stale or lagging mirror cannot hide a newer signed release on GitHub.
- **Scheduling & pre-launch re-hash**: Automatic checks run at most once per day (starting ~20 s after launch, cached in
  `update-manifest.json`). When Auto-download updates is enabled, verified updates download to `%TEMP%\DotAny-update`
  (`.part` until verified) and wait for explicit user approval. Before launching, the installer is hashed again in case
  the temp file was altered on disk.
- **Installation**: On Windows, launches `DotAny-Setup.exe --update --root <folder> [--tools <keys>]`. On macOS,
  extracts `DotAny-mac.zip` with `ditto`, verifies every `.app` carries a `com.dotany.` bundle ID and includes
  `DotAny.app`, and swaps only currently installed apps atomically (rolling back on error without restoring uninstalled
  tools).

### Network Activity

The hub makes only these network requests (all blocked when Offline Mode is on):

- **Updates**: HTTPS `GET` requests to `dotany.app`, `github.com`, and `*.githubusercontent.com` with `User-Agent:
  DotAny/<version>` and no identifying payload. Redirects (max 5) are followed manually with host allowlist checks at
  every hop; download sizes are capped (1 MiB for metadata, 512 MiB for installers).
- **Contact Us**: Single HTTPS `POST` (no redirects) of `{ "text", "version", "lang", "system" }` (max 4,000 chars) to
  `https://dotany.app/feedback:443` only when the user clicks Send. Unsent drafts persist locally in
  `feedback/draft.json` and are deleted upon a `200 {"result":"accepted"}` response.
- **Notices**: HTTPS `GET https://dotany.app/notices` (no redirects, 1 MiB cap) at most once a day while the hub runs,
  and when the Broadcast page is opened; nothing is sent with it. Pressing an emoji sends `POST /notices/react`
  `{ "id", "emoji", "on" }`, picking a poll option sends `POST /notices/vote` `{ "id", "option", "from" }`, each only on
  that press and with nothing that identifies the person or computer. Which emoji and option were chosen is kept only
  in `notices/mine.json`. Pictures arrive as SVG and are shown only as images (`<img>`), so nothing in them runs.
- **Offline Mode**: Configured under **Settings › System** (`dotany-offline`), blocking update checks, downloads,
  notices, and feedback across all tools. Already downloaded and verified updates can still be installed.

## Platform Notes (Windows & macOS)

- **Windows**: Frameless window with custom title bar controls; `windows-app-manifest.xml` enables Windows 10/11 Snap
  Layouts and v6 common controls. Launch at login writes `HKCU\Software\Microsoft\Windows\CurrentVersion\Run\DotAny`
  (`dotany.exe --autostart`); context-menu integration writes `DotAnyConvert` verbs under
  `HKCU\Software\Classes\SystemFileAssociations`. Uses WinHTTP so system proxies, PAC scripts, and enterprise root
  certificates work automatically.
  - **Microsoft Store (MSIX) edition** (`dotany_base::platform::packaged()`): Uses the `DotAnyStartup` `StartupTask`
    API for login startup, queries `StoreContext` for updates instead of `DotAny-Setup.exe`, omits the auto-download
    and Explorer context-menu switches, and offers a one-time migration (`uninstall.exe --quiet --to-store`) when an
    existing standalone installation is detected so user-chosen file associations carry over cleanly via
    `dotany.exe --open-with`.
- **macOS**: Single `DotAny.app` instance; hides from the Dock when launched at login via `SMAppService` until a window
  is shown. Uses `NSURLSession` for system proxy/certificate support, Finder Quick Actions for **Convert with DotAny**,
  and `NSWorkspace.setDefaultApplication` (storing prior handlers in `default-apps-before.json`) for Default Apps.
  Dropping files on the Dock icon opens the batch converter.

## License

MIT — see the root [`LICENSE`](../LICENSE). Third-party library licenses are displayed in Settings › About › Licenses
& Credits.
