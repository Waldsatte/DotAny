<div align="center">

<img src="hub/src-tauri/icons/icon.png" alt="DotAny" width="84" />

# DotAny

An open-source desktop suite for everyday and specialist files.

[Website](https://dotany.app) · [Try Live in Browser](https://dotany.app/#formats) · [Download](https://github.com/Waldsatte/DotAny/releases) · [Issues](https://github.com/Waldsatte/DotAny/issues) · [简体中文](README.zh-CN.md)

<br />

<img src=".github/readme/demo.webp" alt="DotAny demo" width="800" />

<details>
<summary>Interface preview (adapts to your GitHub light / dark theme)</summary>
<br />
<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/readme/home-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset=".github/readme/home-light.png" />
  <img src=".github/readme/home-light.png" alt="DotAny interface preview" width="800" />
</picture>
</details>

</div>

DotAny is a free, open-source desktop suite for Windows and macOS. It packages 13 standalone native tools, a launcher hub, and the `dotany` CLI/MCP server into a single installer covering 80+ formats (100+ extensions including legacy and specialist types), with built-in offline format conversion.

- **Unified native suite**: 13 standalone tools plus a launcher hub sharing one light/dark interface with four color schemes; tabbed single-window mode; no ads, and no account wall
- **Compact footprint**: ~71 MB Windows installer (~205 MB full install; ~79 MB macOS DMG), fast startup, and optional per-tool selection on Windows
- **Built-in format conversion**: Convert directly from Save As in each tool, or batch-convert offline via the hub, context menu, or `dotany` CLI
- **Local-first with Offline Mode**: No accounts, no telemetry, and no cloud uploads. Network access is limited to optional update checks, the hub's Broadcast notices, Contact Us messages you choose to send, Academic's on-demand typesetting kit/package/DOI requests, and pasted web images in Text; turning on **Offline Mode** under **Settings › System** disables all external requests across every tool and the CLI
- **Cross-platform & localized**: Signed and notarized on macOS (Apple silicon, macOS 13+) and available for 64-bit Windows, in 16 languages

## Tools & Supported Formats

Click any tool name for its full feature list and technical documentation.

| Tool | Highlights & Built-in Conversion | Supported Formats (including extended) |
| :--- | :--- | :--- |
| [PDF](pdf/README.md) | In-place paragraph editing (subset font embedding), permanent 200 DPI redaction, bookmark editing, rectangles, page numbers, forms, signatures, region snapshots, drag reorder/merge/split, 2-level compression; exports Word (`.docx`), PNG, JPG | pdf (insert jpg, png as pages) |
| [Text](text/README.md) | Rich Word (`.docx`) editing, comments, tracked changes, table borders/shading, ChemDraw round-trip editing via Molecule (Windows), Markdown, code/JSON outline, 500 MB+ virtualized log viewer with live tail; exports PDF; converts `doc`/`rtf`/`odt` to `docx`/`md`/`txt` | txt, md, docx, doc, rtf, odt, json, yaml, toml, ini, xml, log, srt, vtt, ass, ssa, html, css, js, ts, py, java, c, cpp, go, rs, sh; plus nfo, diz, ans |
| [Image](image/README.md) | Wide-gamut ICC color management, lossless JPG rotation, animated GIF/WebP crop & rotate, adjustments, brush & text; converts across image formats | jpg, jpeg, png, webp, gif, svg, bmp, tiff, ico; plus tga, qoi, pbm, pgm, ppm, pnm, pam, farbfeld, pcx, iff/ilbm |
| [Sheets](sheets/README.md) | Cell formatting, charts, pivot tables, conditional formatting, comments, and 75 built-in functions; filtering, sorting, text-to-columns, deduplication, sheet diffing, and CSV encoding switching; opens SQLite / DBF / XLS (including HTML and XML exports) / ODS and converts to XLSX / CSV / TSV | xlsx, csv, tsv, xls, ods, xlsm; plus xlsb, fods, dbf, sqlite, sqlite3, db |
| [Slides](slides/README.md) | Slide editing, animations & transitions, multi-screen presenter view with laser pointer; exports native-size PDF and up to 4K PNG; strips macros from `pptm` to `pptx` | pptx, ppsx, potx, pptm; plus ppsm, potm |
| [Video](video/README.md) | Native OS playback with zero bundled codecs, container-level lossless keyframe trimming, title/cover editing, external subtitles and embedded subtitle tracks | mp4, m4v, mkv, mov, webm, avi, wmv; plus srt, vtt, ass, ssa subtitles |
| [Audio](audio/README.md) | 32-bit float non-destructive trimming, ITU-R BS.1770 loudness normalization (-16 LUFS), stereo reverb, fades, tags & cover art; converts to MP3/FLAC/WAV/AIFF/OGG | mp3, flac, wav, aiff, aifc, ogg, oga, m4a; plus mod, xm, s3m, it, au, snd, voc |
| [Archive](archive/README.md) | Streaming extract/repack, AES-256 ZIP/7z encryption, Spacebar preview, drag-out extraction, encoding fix for garbled filenames; converts read-only archives to ZIP/TAR.GZ | zip, 7z, tar, gz, rar; plus tar.bz2, tar.xz, tar.zst, bz2, xz, zst, lzh/lha, cpio, ar, deb, rpm |
| [Books](books/README.md) | Paginated & scroll reading, frequency-split Noto Serif SC, stable word-count page numbers, footnote popups, full-book search & bookmarks | epub, fb2, fbz, cbz, cbt, cb7, djvu, djv, mobi, prc, azw3, txt |
| [3D](model/README.md) | Material/clay/wireframe modes, corner-snapping measurement, 3-axis section cut, animations, manifold & volume calculation, 8K transparent PNG snapshots; converts to GLB/OBJ/STL | glb, gltf, obj, stl, fbx, 3mf; plus ply, off, vox, gcode, gco, nc |
| [Molecule](molecule/README.md) | 3D cartoon, ball-and-stick, space-filling, and surface views; biological assemblies, NMR models, ligand binding sites with hydrogen bonds, distance/angle/dihedral measurement, residue selection, depth cueing; 2D ChemDraw viewer and chemical structure editor (bonds, wedges, rings, charges, reaction arrows, live formula/exact mass) saving CDX/CDXML/MOL; converts to PDB/mmCIF/SDF/XYZ and exports PNG/SVG/PDF | pdb, cif, sdf, mol, mol2, xyz, cdxml, cdx; plus ent, pdbqt, mmcif, sd, and gzipped variants |
| [Academic](academic/README.md) | Side-by-side LaTeX and Typst editor with live preview and SyncTeX; multi-file project, section, figure, and table outline; BibTeX/biblatex with DOI lookup and local Zotero citations; supports local TeX/Typst or on-demand built-in typesetting kit (~95 MB Windows, ~135 MB macOS); exports PDF and editable Word (`.docx` from LaTeX) | tex, typ, bib; plus ltx |
| [Recorder](recorder/README.md) | Records programs, the whole computer, and the microphone together; crash-safe disk streaming (10 ms flush, automatic header repair), markers with notes, handoff to Audio with separate tracks; exports WAV/FLAC/MP3 | Records 16-bit WAV; exports wav, flac, mp3 |
| [Batch Converter](shared/convert/README.md) | Offline batch conversion via the hub or system context menu across 7 format families with live size estimation | Images, audio, tables/databases, documents, PDF→PNG, 3D models, archives |
| [`dotany` CLI & MCP](cli/README.md) | Headless CLI and stdio MCP server for structured reading, PNG rendering, conversion, and in-place editing using DotAny's engines | All major suite formats |

Some legacy and proprietary formats are view-only (`doc`, `rtf`, `odt`, `rar`, `xls`, `xlsm`, `pptm`, `m4a`, `avi`, `wmv`, etc.); most can be saved or converted directly into editable open formats.

## Download

- [DotAny.dmg](https://dotany.app/releases/latest/DotAny.dmg) (macOS 13 or later, Apple silicon; signed and notarized)
- [DotAny-Setup.exe](https://dotany.app/releases/latest/DotAny-Setup.exe) (Windows, 64-bit)
- [Microsoft Store](https://dotany.app/releases/store) (Windows, 64-bit; updates are delivered through the Store)

Previous builds are archived in [Releases](https://github.com/Waldsatte/DotAny/releases).

<details>
<summary>What the installer changes</summary>

- **Default apps (Windows).** The installer registers each tool for its supported file types, adds it to Open with,
  and sets DotAny as the default for most of them. `html`, `htm`, `ts`, `nc`, `db`, `mod`, and `snd` are registered only.
  Code, data, and typesetting files (`py`, `js`, `json`, `xml`, `tex`, `typ`, `bib`, `cdx`, etc.) default to DotAny only
  if no other default exists. Defaults you chose manually in Windows are never changed. Uninstalling restores the previous
  defaults. To review or change them, open the hub's Default Apps page, which links to the matching Windows settings. On
  macOS, the hub's Default Apps page sets them directly.
- **Fonts (Windows).** The installer registers HarmonyOS Sans SC, along with the Traditional Chinese, Japanese, and
  Korean fonts, for the current user. All DotAny windows share them, and they appear in other apps' font lists.
  Uninstalling removes them.
- **Launch at login.** On Windows and macOS, DotAny starts in the background at login without showing a window. To
  disable it, turn off **Launch DotAny at login** (Windows) or **Open DotAny at login** (macOS) in the hub's Settings,
  or use System Settings › General › Login Items on macOS.
- **The `dotany` command.** The installer places `dotany.exe` in a dedicated `bin` subfolder and adds it to the current
  user's `PATH`; uninstalling removes it. On macOS, the command is located at `DotAny.app/Contents/Helpers/dotany`.
  MCP clients and scripts can connect over stdio via `dotany mcp`. See [`cli/README.md`](cli/README.md).
- **Install location.** Windows: `%LOCALAPPDATA%\Programs\DotAny`, current user only, no administrator rights
  required. Choose a full install or individual tools; the hub is always included. macOS: drag the DotAny folder from
  the DMG to Applications. To uninstall, move that folder to the Trash.

</details>

<details>
<summary>Network activity and update verification</summary>

- **Updates.** The hub checks for a new release when you click Check for Updates, and automatically at most once a
  day. New releases download in the background (disable under Settings › Auto-download updates) and install only when
  you click Update. Before installing, the hub verifies the signature of the release's SHA-256 list against a built-in
  public key, then verifies the download against that list. It queries `dotany.app` first, then GitHub, over HTTPS only,
  and rejects downgrades. This is not Authenticode signing and does not suppress the first-run SmartScreen prompt on Windows.
- **Contact Us.** Nothing is sent until you click Send. The message, hub version, interface language, and OS (Windows
  or macOS) are then sent to `dotany.app` over HTTPS.
- **Broadcast.** The hub's Broadcast page shows short announcements. Their list is fetched from `dotany.app/notices`
  over HTTPS at most once a day while the hub runs, and again when you open the page; nothing is sent with the request.
  Pressing an emoji on a notice or picking a poll option sends only that choice to `dotany.app`, with nothing that
  identifies you or your computer. Which ones you chose is kept only on your computer.
- **DotAny Text.** Images in content pasted from a web page are fetched once from their URLs over HTTPS when you paste,
  so the document embeds them. Nothing else is fetched or sent.
- **DotAny Academic.** If no local TeX/Typst installation is detected, the typesetting engines and common packages
  download once from `tex.dotany.app` the first time Academic opens, and additional LaTeX packages download on first use
  (the request names only the file). Typst documents importing external packages fetch them from the Typst package
  registry. A DOI is sent to `doi.org` only when you choose Look Up Reference. Zotero citations communicate only with
  the local Zotero application.
- **Offline Mode.** Enabled under the hub's **Settings › System**, it applies to every tool and the `dotany` CLI:
  external requests stop immediately and none of the above traffic is sent. An update already downloaded and verified can
  still be installed.

</details>

<details>
<summary>Verifying a download</summary>

Each release includes `SHA256SUMS.txt`, its signature, and `manifest.json` (the version and SHA-256 of every file in
the installer). Compare the download's SHA-256 against its entry in `SHA256SUMS.txt`:

- PowerShell: `Get-FileHash .\DotAny-Setup.exe -Algorithm SHA256`
- macOS: `shasum -a 256 DotAny.dmg`

To verify `SHA256SUMS.txt` itself the way the hub does, check its signature with
[minisign](https://jedisct1.github.io/minisign/) and the hub's built-in public key (`TRUSTED_KEYS` in
`hub/src-tauri/src/update.rs`):

```
minisign -Vm SHA256SUMS.txt -x SHA256SUMS.txt.sig -P RWRTNXn4HhYmDLLt259wSyXBPb3H1itR3a+ApiZcvVPp3uX3J00Rjkca
```

You can also verify GitHub Actions build provenance with:

```
gh attestation verify DotAny-Setup.exe --repo Waldsatte/DotAny
```

</details>

## Build from Source

Each tool is a standalone [Tauri 2](https://tauri.app) app in its own directory. Requires
[Node.js](https://nodejs.org) and [Rust](https://rustup.rs) (plus the MSVC toolchain on Windows). To build a single
tool, e.g. Text:

```bash
git clone https://github.com/Waldsatte/DotAny.git
cd DotAny/text
npm ci
npx tauri build --no-bundle
```

The binary is written to `src-tauri/target/release/dotany-text.exe` and runs in place.

<details>
<summary>Building all tools, the installer, and the macOS package</summary>

Each tool consists of a frontend in `src/` (bundled with esbuild) and a Rust backend in `src-tauri/`. Any current
stable Rust works; the release workflow pins a version via `RUST_TOOLCHAIN` and uses Node 22. On Windows, the apps run
on Microsoft Edge WebView2.

All programs plus the installer, in Git Bash from the repository root. `CARGO_TARGET_DIR` is a Cargo target directory
shared by all programs; `DOTANY_BUILD` is where the built binaries are collected for packaging (see
[`.github/scripts/build-programs.sh`](.github/scripts/build-programs.sh)):

```bash
export CARGO_TARGET_DIR=C:/build/target DOTANY_BUILD=C:/build/programs
bash .github/scripts/build-programs.sh windows
cargo build --release --manifest-path installer/src-tauri/Cargo.toml
mkdir -p "$DOTANY_BUILD/cargo-target-installer/release" out
cp "$CARGO_TARGET_DIR/release/dotany-setup.exe" "$DOTANY_BUILD/cargo-target-installer/release/"
"$CARGO_TARGET_DIR/release/dotany-pack.exe" --repo "$PWD" --out "$PWD/out"
```

This mirrors the release workflow ([`.github/workflows/release.yml`](.github/workflows/release.yml)).
The output in `out/` is `DotAny-Setup.exe` and `manifest.json`. See [`installer/README.md`](installer/README.md) for
the installer and its packer.

macOS (Apple silicon; requires Xcode Command Line Tools, Node.js, and Rust): run `npm ci` in each app directory,
then:

```bash
node shared/scripts/mac-release.mjs hub text image audio video pdf archive sheets slides books model molecule academic recorder
node shared/scripts/mac-release.mjs --package
```

This produces `DotAny.dmg` and `DotAny-mac.zip`. See the header comment in `shared/scripts/mac-release.mjs` for signing
and notarization options.

Unit tests live alongside the source and run with `cargo test`. End-to-end tests and their sample files are not
included in this repository.

</details>

<details>
<summary>Repository layout</summary>

| Directory | Contents |
| :--- | :--- |
| `text/`, `image/`, `audio/`, `video/`, `pdf/`, `archive/`, `sheets/`, `slides/`, `books/`, `model/` (3D), `molecule/`, `academic/`, `recorder/` | One tool each: `src/` (frontend), `src-tauri/` (Rust backend), `scripts/` (frontend build) |
| `hub/` | The DotAny hub: new files, recent files, batch converter, tool installation and updates, default apps |
| `cli/` | `dotany`, the CLI and MCP server for reading, rendering, converting, and editing files using DotAny's engines |
| `installer/` | `DotAny-Setup.exe`, the single Windows installer for the suite, and `dotany-pack`, which packages it |
| `shared/` | Common foundation: `web/` (window shell, components, stylesheet, translations), `rust/` (`dotany-base`: saving, settings, recent files, window), shared readers and writers (`picture/`, `sound/`, `sound-encode/`, `table/`, `unpack/`, `repack/`, `words/`, `office-lock/`), `convert/` (batch converter), `fonts/`, `scripts/` (frontend build, license notices, macOS packaging), `upstream-licences/`, `starter/` (new-tool template) |
| `.github/` | Release and check workflows and build scripts |

Each directory has its own developer `README.md`. See [`shared/README.md`](shared/README.md) for the shared foundation.

</details>

## Built On

Built with [Tauri](https://tauri.app), integrating CodeMirror, ProseMirror, PDF.js, lopdf, three.js, Indigo,
OpenChemLib, Symphonia, calamine, libarchive, sevenz-rust2, and other open-source libraries. Full license texts are
bundled in the app under Settings › About › Licenses & Credits.

## Feedback

Report bugs or request format support in [Issues](https://github.com/Waldsatte/DotAny/issues). Submit code
contributions via [Pull Requests](https://github.com/Waldsatte/DotAny/pulls); see
[CONTRIBUTING.md](.github/CONTRIBUTING.md) for guidelines. Report security issues privately via GitHub's private
vulnerability reporting or contact@dotany.app.

## License

[MIT](LICENSE), except DotAny Books (`books/`), which is [GPL-3.0-or-later](books/LICENSE) due to DjVu.js. Bundled fonts and third-party code keep their own licenses; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
