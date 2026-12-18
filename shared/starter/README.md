# DotAny Starter

Minimal template app for creating a new DotAny tool. It wraps an empty workspace in the shared DotAny shell—providing
the top bar, File menu with recent files, drag-and-drop, Save As with size estimation, unsaved-changes prompts,
Settings (themes, languages, licenses), and per-window file management. It opens `.txt` and `.md` files as raw bytes
and saves them back atomically without interpretation. It is a [Tauri 2](https://tauri.app) app (`src/` plain JS
bundled with esbuild + `src-tauri/` Rust backend) and is not intended to ship to end users.

## Supported Formats

| Format | Opens | Saves As |
| :--- | :--- | :--- |
| TXT, Markdown | Raw bytes | TXT, Markdown |

## Creating a New Tool from Starter

Example steps for creating a top-level tool named `recorder`:

1. **Copy** `shared/starter` to `recorder/` (excluding `node_modules`, `dist`, and build outputs).
2. **Update relative paths** (moving up one directory level):
   - `src-tauri/Cargo.toml`: `dotany-base = { path = "../../shared/rust" }`
   - `scripts/build.mjs`: `import { buildTool } from '../../shared/scripts/build.mjs';`
   - Keep `@dotany/web/...` imports unchanged (aliased to `shared/web` by esbuild).
3. **Rename identifiers** (replace `Starter` / `starter`):
   - `package.json` `name`; `tauri.conf.json` `productName` and `identifier` (`com.dotany.recorder`); `Cargo.toml`
     package, lib, and bin names; and the crate name in `src-tauri/src/main.rs`.
   - `src-tauri/src/app.rs` (`Tool` definition): `name`, `folder`, `data_env`, `user_dir` (`"Music"`, `"Pictures"`,
     `"Videos"`, or `"Documents"`), `extensions`, and `sniff`.
   - `src/main.js`: `name`, `dropTitle`, `fileKind`, `formats`, and `formatOf`.
   - `scripts/build.mjs`: `name` and Lucide `icons` (`file` for recent rows plus tool-specific buttons).
   - Replace placeholder icons under `src-tauri/icons/`.
   - Register the tool in `installer/payload.json` and run `shared/scripts/mac-plist.mjs` to generate
     `src-tauri/Info.plist` and `src-tauri/lproj/`.
4. **Implement domain logic**: Replace `Doc`, `open_file`, `estimate_save`, and `save_file` in `app.rs`. Call
   `dotany_base::opened_in` on open, `dotany_base::atomic` + `dotany_base::saved_in` on save, and register commands in
   `dotany_base::handler![...]`. Wire `open`, `show`, `clear`, `dirty`, `discard`, `estimate`, `save`, and `saved` in
   `src/main.js`, calling `shell.changed()` after every edit, undo, or redo.
5. **Build the workspace**: Render inside `shell.stage`. Use `shell.place(...)` for floating controls,
   `shell.sidePanel(id, icon, label)` for side panels, and `shell.headButton(...)` for top-bar buttons. Reuse
   `shared/web/parts.js` and CSS variables from `shared/web/family.css` in `src/styles.css`.
6. **Add translations**: Use Simplified Chinese UI strings as keys, provide English in `src/lang/en.json`, and add
   lazy-loaded `src/lang/<code>.json` tables for the remaining languages. Use `shell.translates(...)` for static DOM
   and `shell.onLang(...)` for dynamic redraws.

## Building

From this directory, with Node.js and stable Rust (MSVC toolchain on Windows):

```powershell
npm ci
npx tauri build --no-bundle
```

This runs `node scripts/build.mjs` (writing `dist/`, `src/icons.js`, and `src/notices.generated.js`) and builds
`dotany-starter.exe` in `release/` under `CARGO_TARGET_DIR` (or `src-tauri/target`).

## Code Layout

- `src/main.js`: single `createShell` setup connecting hooks to `@dotany/web/shell.js`
- `src/backend.js`: tool-specific IPC wrappers alongside `@dotany/web/backend.js`
- `src/lang/`: tool-specific localization tables
- `src/styles.css`: tool-specific CSS layered after `shared/web/family.css`
- `src-tauri/src/app.rs`: `Tool` metadata, per-window state (`PerWindow`), and IPC commands
- `src-tauri/src/main.rs`, `lib.rs`: entrypoint delegating to `app::run`
- `src-tauri/tauri.conf.json`, `capabilities/default.json`, `windows-app-manifest.xml`, `Info.plist`, `lproj/`:
  window config, CSP, Tauri permissions, and OS manifests

## Safety & Platform Defaults

- Atomic writes via `dotany_base::atomic::atomic_write` with structured error reporting (`readonly`, `diskfull`,
  `denied`, etc.).
- Per-window state via `PerWindow<T>` (never assumes a single `main` window).
- Release profile keeps `panic = "unwind"` so async command panics fail cleanly and log to `crash.log`.
- Strict CSP (`default-src 'self'`, IPC-only `connect-src`) and minimal Tauri capabilities (`core:event:default`,
  window drag/maximize only).
- Runs on Windows (WebView2, Windows 10/11 Snap Layouts via `windows-app-manifest.xml`) and Apple silicon macOS
  (`Info.plist` + `lproj/`).
