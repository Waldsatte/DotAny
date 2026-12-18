# DotAny Setup

DotAny Setup is the Windows installer for the DotAny suite: a single executable (`DotAny-Setup.exe`) bundling the hub,
the `dotany` CLI, and all 13 tools, with full or selective per-tool installation. Running the same binary without its
appended payload serves as `uninstall.exe`.

It is a Windows-only [Tauri 2](https://tauri.app) app using plain HTML/CSS/JS in `src/` (no JS bundler required) and a
Rust backend in `src-tauri/`. On macOS, DotAny ships as a DMG containing `.app` bundles dragged to Applications.

All installed files are appended to `dotany-setup.exe` as a single zstd stream using a 64 MB dictionary window, allowing
shared Rust crates and Tauri runtime code across the 15 executables to deduplicate heavily during compression.

## Installation Layout

The wizard has four steps: Full vs. Custom mode and target directory, optional tool selection (the hub is always
required), installation progress, and completion (with toggles for **Launch DotAny at login** and **Open DotAny**).

By default, DotAny installs per-user without administrator rights to `%LOCALAPPDATA%\Programs\DotAny`. Choosing a custom
directory that is not named `DotAny` creates a `DotAny` subdirectory inside it. All GUI executables live in one flat
directory so tools locate each other via `sibling_tool` (`shared/rust/src/platform/`):

```text
DotAny\
  dotany.exe                 Hub launcher
  dotany-text.exe ...        Installed tools
  libmp3lame.dll             Shared LAME 3.100 library (Hub converter, Audio, Recorder)
  bin\dotany.exe             `dotany` CLI/MCP binary (only `bin\` is added to user PATH)
  bin\libmp3lame.dll         LAME library for CLI MP3 encoding
  fonts\                     Shared suite fonts and their license files
  uninstall.exe              Uninstaller
  install.json               Manifest of installed files and registry keys
```

Start Menu shortcuts are created under a `DotAny` folder for the hub and each installed tool.

## Registry & System Changes

All registry keys are written under `HKEY_CURRENT_USER` (`src-tauri/src/reg.rs`) so installation, updates, and
uninstallation never require elevation:

- **File type registration**: For each tool's formats (`payload.json`), registers ProgIDs (`DotAny.<Tool>.<ext>`),
  `Software\Classes\.<ext>\OpenWithProgids`, `Software\Classes\Applications\dotany-<tool>.exe`, and
  `Software\DotAny\<Tool>\Capabilities` (referenced in `Software\RegisteredApplications` for Windows Default Apps).
  Recorder registers no file associations.
- **Default file associations (`claim` rules in `payload.json`)**:
  - `never`: `html`, `htm`, `ts`, `nc`, `db`, `mod`, `snd` are added to Open with only and never set as default.
  - `polite`: code, data, and typesetting extensions (`py`, `js`, `mjs`, `tsx`, `jsx`, `css`, `json`, `jsonc`, `yaml`,
    `yml`, `toml`, `ini`, `xml`, `cdx`, `tex`, `ltx`, `bib`, `typ`) become DotAny's default only if neither HKCU nor
    HKLM already defines a default handler.
  - All other listed extensions default to DotAny (saving any prior HKCU default in `DotAny.Before` for restoration on
    uninstall; HKLM defaults are shadowed and automatically resume after uninstall).
  - Existing `ShellNew` subkeys under a displaced ProgID are copied to `DotAny.<Tool>.<ext>\ShellNew` so Office/WPS
    entries remain in File Explorer's New menu, and are removed on uninstall.
  - Windows `UserChoice` keys are never modified. Upgrades and uninstalls touch defaults only while they still point to
    DotAny.
- **Fonts**: Registers HarmonyOS Sans SC/TC, Noto Sans JP DotAny, and Pretendard under
  `HKCU\Software\Microsoft\Windows NT\CurrentVersion\Fonts` pointing directly to `fonts\` (notified via
  `AddFontResource` / `WM_FONTCHANGE`) so all DotAny windows share a single OS-cached copy. These fonts appear in other
  apps' font menus and are unregistered on uninstall. Stack Sans remains app-private (`dotfont:`), while Books' serif
  and Text's monospace fonts are embedded inside their respective binaries.
- **Launch at login**: Writes `HKCU\Software\Microsoft\Windows\CurrentVersion\Run\DotAny` =
  `"<folder>\dotany.exe" --autostart` (enabled by default unless unchecked on the final step or suppressed via
  `--no-autostart`).
- **User `PATH`**: Appends `<folder>\bin` to `HKCU\Environment\Path` (preserving value type such as `REG_EXPAND_SZ`)
  and broadcasts `WM_SETTINGCHANGE`. Removed cleanly on uninstall.
- **Uninstall & metadata**: Registers `HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\DotAny` and
  `HKCU\Software\DotAny` (`InstallLocation`, `Version`).

## Staging, Commit, and Rollback

1. **Stage**: Extracts selected files into `<folder>\.dotany-staging` and verifies every file's SHA-256. Cancellation
   or failure removes the staging directory without altering existing files.
2. **Commit**: Moves replaced files into `.dotany-old`, moves staged files into place, updates registry keys, Start Menu
   shortcuts, and `install.json`, then deletes `.dotany-old`. Any failure rolls back files and registry keys. Tools
   deselected during a Custom reinstall are removed along with their keys.

Running tools do not block upgrades (Windows allows renaming running binaries into `.dotany-old`). The hub is asked to
close gracefully, terminated after 5 seconds along with its WebView2 child processes if needed, and relaunched after
commit without inheriting installer handles.

If Microsoft Edge WebView2 Runtime is missing, the interactive installer displays a prompt linking to Microsoft's
download page; quiet installs continue and record the condition in the log.

## CLI Flags (Quiet, Update, Uninstall)

```text
DotAny-Setup.exe --quiet [--root <folder>] [--full | --tools text,audio] [--no-autostart] [--log <file>]
DotAny-Setup.exe --update [--root <folder>] [--tools text,audio] [--quiet] [--log <file>]
uninstall.exe --quiet [--remove-settings] [--to-store] [--log <file>]
```

- **Exit codes**: `0` success, `1` canceled, `2` insufficient disk space, `3` permission denied, `4` a DotAny tool is
  currently running, `5` other error. `--log` writes structured JSON output.
- **Update mode (`--update`)**: Invoked by the hub after verifying `DotAny-Setup.exe` against signed `SHA256SUMS.txt`.
  Updates all currently installed tools (and adds any listed in `--tools`), preserves login startup preferences, prompts
  to close open tools (or exits with code `4` in `--quiet` mode), restarts the hub, and exits automatically.
- **Uninstall**: `uninstall.exe` copies itself to `%TEMP%` so it can remove its own installation directory. It refuses
  to proceed while any tool is running, removes only entries recorded in `install.json` plus hub/Archive context-menu
  keys, restores prior HKCU file associations, and preserves user-created files and `%APPDATA%\DotAny` unless
  **Also remove preferences and history** (`--remove-settings`) is selected.

## Building and Packing

Build all tools first, then compile `dotany-setup` and `dotany-pack` from the repository root in Git Bash (matching
`.github/workflows/release.yml`):

```bash
export CARGO_TARGET_DIR=C:/build/target DOTANY_BUILD=C:/build/programs
bash .github/scripts/build-programs.sh windows
cargo build --release --manifest-path installer/src-tauri/Cargo.toml
mkdir -p "$DOTANY_BUILD/cargo-target-installer/release" out
cp "$CARGO_TARGET_DIR/release/dotany-setup.exe" "$DOTANY_BUILD/cargo-target-installer/release/"
"$CARGO_TARGET_DIR/release/dotany-pack.exe" --repo "$PWD" --out "$PWD/out"
```

```text
dotany-pack [--repo <DotAny folder>] [--setup <dotany-setup.exe>] [--out <folder>] [--level 1-22]
```

`dotany-pack` reads `payload.json` (pulling component versions from each tool's `tauri.conf.json`), verifies all inputs
exist (exiting with code `2` if anything is missing), appends the zstd stream (default level 19), and outputs
`DotAny-Setup.exe` and `manifest.json`. The payload reader searches near the end of the file so Authenticode signatures
appended later remain compatible (`uninstall.exe` is sliced before the payload and would require separate signing).

## Microsoft Store (MSIX) Packaging

`msix/manifest.mjs` generates `AppxManifest.xml` from `payload.json` so the Store package ships the exact same tools,
versions, and file types:

```bash
node installer/msix/manifest.mjs --out AppxManifest.xml
node installer/msix/pack.mjs --build <DOTANY_BUILD> [--out <folder>] --sdk <folder with makeappx.exe and makepri.exe>
```

Because MSIX packages allow at most 8 applications and cannot modify global defaults or `PATH`, the package declares a
single Hub application whose Open with handlers launch each tool executable directly, exposes a single
`WindowsApps\dotany.exe` execution alias (routing `--open-with <tool> <file>`), loads fonts from the package's `fonts\`
folder, and declares microphone capability for Recorder.

When migrating from a standalone install to the Store edition, the hub runs `uninstall.exe --quiet --to-store`, which
rewrites any user-selected `DotAny.<Tool>.<ext>` ProgIDs referenced in `UserChoice` / `UserChoiceLatest` to launch
through the Store alias while cleanly removing the standalone installation.

## Code Layout

| Path | Role |
| :--- | :--- |
| `src/` | Installer UI (`index.html`, `styles.css`, `main.js`) and `lang/` translations |
| `src-tauri/src/lib.rs` | Entrypoint dispatching interactive install, quiet mode, update mode, and uninstall |
| `src-tauri/src/app.rs` | Tauri window setup and IPC commands |
| `src-tauri/src/engine.rs` | Staging, atomic commit/rollback, uninstall, and login startup |
| `src-tauri/src/reg.rs` | HKCU registry operations |
| `src-tauri/src/system.rs` | Directories, shortcuts, process termination, disk space, and font registration |
| `src-tauri/src/payload.rs` | Appended zstd payload layout and reader |
| `src-tauri/src/manifest.rs` | `manifest.json` and `install.json` schemas |
| `src-tauri/src/words.rs` | Pre-window localization strings |
| `src-tauri/src/bin/pack.rs` | `dotany-pack` binary |
| `payload.json` | Component definitions, file mappings, association claim rules, and uninstall cleanup keys |
| `msix/manifest.mjs`, `msix/pack.mjs`, `msix/assets/` | MSIX manifest generator, Store packager, and tile icon assets |

All write targets can be redirected via environment variables (`DOTANY_SETUP_HIVE`, `DOTANY_SETUP_ROOT`, etc.) for
isolated testing.
