# DotAny 3D — 3D Model Viewer, Measurer & Converter (GLB, OBJ, STL, 3MF, FBX, G-code)

> Part of [DotAny](../README.md) · [Website & Live Demo](https://dotany.app/) · [Download](https://github.com/Waldsatte/DotAny/releases)

DotAny 3D inspects, measures, cross-sections, animates, and converts 3D models without modifying the original file
until you save. It is a [Tauri 2](https://tauri.app) app with a plain JavaScript + [three.js](https://threejs.org)
frontend in `src/` (bundled with esbuild) and a Rust backend in `src-tauri/` for Windows (WebView2) and Apple silicon
macOS. Its source directory is `model/`, crate name `dotany-model`, and binary `dotany-model.exe` (displayed to users
as **DotAny 3D**).

## Supported Formats

| Format | Extensions | Opens | Saves As |
| :--- | :--- | :--- | :--- |
| glTF / glTF Binary | `.glb`, `.gltf` | Yes (with companion `.bin` and textures) | GLB, OBJ, STL |
| Wavefront OBJ | `.obj` | Yes (with companion `.mtl` and textures) | GLB, OBJ, STL |
| STL | `.stl` | Yes (binary and ASCII) | GLB, OBJ, STL |
| 3MF | `.3mf` | Yes (read-only) | STL (default), GLB, OBJ |
| FBX | `.fbx` | Yes (read-only) | GLB (default), OBJ, STL |
| PLY | `.ply` | Yes (read-only, mesh or point cloud) | GLB (default), OBJ, STL |
| OFF | `.off` | Yes (read-only) | OBJ (default), GLB, STL |
| G-code | `.gcode`, `.gco`, `.nc` | Yes (read-only toolpath, non-solid) | GLB, OBJ |
| MagicaVoxel | `.vox` | Yes (read-only, v150 & v200) | GLB (default), OBJ, STL |

Viewport snapshots export as PNG from the Save As dialog at 1080p, 2160p, or 4320p height with optional transparent
background (excluded from Recent Files). Toolpaths and point clouds have no faces, so STL export is disabled for them.

glTF files requiring unsupported extensions (such as KTX2 or Basis compressed textures) and unsupported FBX versions are
refused with an explicit notice. Draco and meshopt decoding are supported; exported files are always written
uncompressed.

## Features

- **Camera & display**: Orbit with left mouse button, pan with middle/right button, zoom toward cursor with scroll
  wheel, snap to Perspective / Front / Side / Top views, double-click any part to focus, and switch between Textured
  Materials, Clay, and Wireframe shading.
- **Measurement & sectioning**: Press `M` to show bounding dimensions and measure point-to-point distance with vertex
  snapping. Press `C` for an interactive cross-section plane (choose axis, slide offset, flip direction).
- **Animations & hierarchy**: Play/pause (`Space`), scrub timelines, switch clips, and select, hide, or isolate
  individual scene parts from the Parts panel.
- **Model info & export**: Inspect format, bounding dimensions, triangle/vertex counts, materials, textures, animations,
  file size, and (for STL/OBJ/3MF meshes) watertightness and volume. Override units (mm, cm, m, in) for unitless formats
  and toggle Z-up / Y-up orientation. Export to GLB, OBJ, or STL (omitting hidden parts by default), print the viewport,
  or copy a viewport image from the File menu.

## Building

From this directory, with Node.js and stable Rust (MSVC toolchain on Windows):

```powershell
npm ci
npx tauri build --no-bundle
```

This runs `node scripts/build.mjs` (extending `shared/scripts/build.mjs` to bundle three.js's Draco decoder into the
generated `src/draco-bin.js`, append embedded three.js third-party licenses to `src/notices.generated.js` via
`shared/scripts/notices.mjs`, and generate `src/icons.js` from `lucide-static`), then compiles `dotany-model.exe` into
`<CARGO_TARGET_DIR>/release/` (default `src-tauri/target/release/`). macOS `.app` bundles, `Info.plist`, and `lproj/`
localization directories are built by `shared/scripts/mac-release.mjs` and `shared/scripts/mac-plist.mjs`.

## Project Structure

**Rust backend** (`src-tauri/src/app.rs`): Tool definition (`TOOL`), IPC commands (`read_model`, `adopt_model`,
`have_beside`, `save_model`), and the `dotmodel:` custom protocol serving companion assets from the model's directory.
All format parsing happens in the frontend.

**Shared crate**: `dotany-base` (`../shared/rust`) provides window chrome, atomic saves, settings, recent files, file
watching, fonts, and OS abstractions.

**Frontend** (`src/`):

- `main.js`: Window controller, dock, measurement overlays, section plane UI, Parts and Info panels, open/save flow.
- `viewer.js`: three.js scene, room environment lighting, camera controls, shading modes, clipping plane, raycasting,
  and PNG snapshot rendering.
- `models.js`: Format loaders, mesh/solid analysis (`statsOf`, `solidOf`, `voxSolid`), and GLB/OBJ/STL exporters.
  `draco.js`: Lazy-loaded Draco WASM decoder.
- `backend.js`: Rust IPC wrappers. `lang/`: Tool-specific translations.
- Shared UI from `shared/web` (`@dotany/web/...`): Window chrome, menus, settings, Save As dialog, shortcuts, gestures,
  audio feedback, shared translations, and license notices. `shared/web/family.css` loads before `src/styles.css`.

## Architecture

- **Frontend parsing**: `read_model` returns the raw file bytes; `readModel` (`models.js`) selects the appropriate
  three.js loader and produces a scene, animation clips, format label, up-axis, and unit metadata. `adopt_model` runs
  only after parsing succeeds, registering the file for watching and Recent Files.
- **Companion asset serving (`dotmodel:`)**: For glTF buffers/textures and OBJ `.mtl`/textures, the frontend checks
  existence via `have_beside` and loads files through `dotmodel:`, strictly scoped to the open model's folder. Missing
  buffers abort loading with the missing filename; missing textures fall back to solid color with a notice.
- **On-demand rendering**: The viewport renders only when invalidated. Z-up models rotate inside a wrapper group so
  source geometry stays intact. Ground plane, shadows, and camera framing compute from visible geometry only. Room
  environment shaders precompile asynchronously (`prepare` in `viewer.js`), and three.js modules lazy-load after window
  startup so the shell opens immediately. Toolpaths and point clouds adapt to the active theme ink color.
- **Mesh analysis & G-code**: Vertex positions weld within 1e-6 of model extent to classify edges (1 face = open, >2
  faces = non-manifold, neither = closed/watertight) and compute signed-tetrahedra volume (skipped above 4M triangles).
  Voxel models analyze directly from voxel occupancy. G-code parses `G0`–`G3` (subdividing arcs), absolute/relative
  coordinates, inch/mm units, and extrusion state — showing extrusion moves, or travel moves when no extrusion occurs.
- **Coordinate-system & unit normalization on export**: Exporters automatically convert orientation and scale to match
  format conventions (glTF: Y-up meters; STL: Z-up millimeters; OBJ: Y-up centimeters) so re-imported files match size
  and orientation. Saving to the source format with no visibility changes writes the original bytes; generated exports
  write atomically via `save_model`.

## Safety & Limits

- **Directory confinement**: Companion asset references resolve strictly within the model's folder; paths attempting
  traversal or carrying foreign absolute paths fall back to their basename and are served only if their canonical path
  lies inside the model directory.
- **Decode-only compression**: Draco and meshopt decode only; Draco WASM runs inside a `blob:` worker, which is why the
  CSP permits `wasm-unsafe-eval` and `blob:` workers while blocking all network access.
- **Large-file safeguards**: Meshes above 1.5M triangles compute smooth vertex normals instead of creased normals. G-code
  files exceeding 60M numeric tokens and OFF files exceeding 50M vertices/faces are refused. FBX texture loading times
  out after 15 seconds. glTF morph targets are excluded from bounding-size calculations.
- **Exact bounds & default units**: Bounding dimensions compute point-by-point across visible geometry rather than
  transformed child boxes. Default units follow format conventions: meters (glTF), declared unit (3MF), millimeters
  (G-code, STL, PLY, OFF, VOX), and centimeters (OBJ, FBX), overridable in the Info panel.

## Platform Notes

- **Windows**: Runs one process per model window with a custom title bar (`windows-app-manifest.xml` enables Windows
  10/11 Snap Layouts). Companion assets serve from `http://dotmodel.localhost/`.
- **macOS**: Runs as a single multi-window process, isolating `dotmodel://localhost/` per window's open model directory.
  Trackpad gestures support two-finger orbit, `Shift` + two-finger pan, and pinch-to-zoom (mouse wheel zooms). Because
  WebKit lacks `requestIdleCallback`, background module loading uses a short timer fallback.
