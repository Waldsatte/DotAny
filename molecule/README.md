# DotAny Molecule — Molecular Structure Viewer & 2D Sketcher (PDB, mmCIF, SDF, MOL2, XYZ, ChemDraw)

> Part of [DotAny](../README.md) · [Website & Live Demo](https://dotany.app/) · [Download](https://github.com/Waldsatte/DotAny/releases)

DotAny Molecule opens macromolecular structures (PDB, mmCIF) and small molecules (SDF, MOL, MOL2, XYZ, ChemDraw) for
interactive 3D visualization, 2D chemical drawing, measurement, and format conversion, leaving the original file
untouched until you save. It is a [Tauri 2](https://tauri.app) app with a plain JavaScript frontend in `src/`
([three.js](https://threejs.org), [Indigo](https://github.com/epam/Indigo), and
[OpenChemLib](https://github.com/cheminfo/openchemlib-js), bundled with esbuild) and a Rust backend in `src-tauri/` for
Windows (WebView2) and Apple silicon macOS. Its source directory is `molecule/`, crate name `dotany-molecule`, and
binary `dotany-molecule.exe`.

## Supported Formats

| Format | Extensions | Opens | Saves As |
| :--- | :--- | :--- | :--- |
| PDB | `.pdb`, `.ent`, `.pdbqt` | Yes (atoms, models, secondary structure, `REMARK 350` assemblies) | PDB, mmCIF, SDF, XYZ |
| mmCIF (PDBx) | `.cif`, `.mmcif` | Yes (atoms, models, secondary structure, assemblies, unit cell) | PDB, mmCIF, SDF, XYZ |
| MDL SDF / MOL | `.sdf`, `.sd`, `.mol` | Yes (V2000 & V3000 with bonds; multi-record matching structures as models) | PDB, mmCIF, SDF, XYZ |
| Tripos MOL2 | `.mol2` | Yes (with bonds) | PDB, mmCIF, SDF, XYZ |
| XYZ | `.xyz` | Yes (multi-frame same-atom trajectories as models) | PDB, mmCIF, SDF, XYZ |
| ChemDraw | `.cdxml`, `.cdx` | Yes (2D drawing: molecules, arrows, text, colors) | CDX, CDXML, MOL, SVG, PDF, PNG, SDF; selected molecule 3D as PDB, mmCIF, XYZ |

All formats also open gzip-compressed (e.g., `1abc.cif.gz` from RCSB PDB), decompressing on read and saving
uncompressed. SDF export uses V2000 (capped at 999 atoms and 999 bonds; disabled when exceeded). Small-molecule and
ChemDraw files expose both 2D and 3D export formats from either view (saving SVG/PDF from 3D, or 3D coordinates of a
selected structure from 2D). Exports reflect the currently built biological assembly and active model.

PNG snapshots export at 1080p, 2160p, or 4320p height with optional transparency (excluded from Recent Files). In 2D
view, vector SVG and PDF export in black using the ACS 1996 journal standard (14.4 pt bond length).

Small-molecule crystallographic CIF files (fractional coordinates + unit cell) are rejected with an explicit notice.
Molecule performs zero network requests and does not read binary MD trajectories (DCD, XTC, etc.).

## Features

- **2D chemical structure editor**: Click the pen button in 2D view (or `New` for a blank canvas) to sketch or edit
  structures with single/double/triple/wedge/hashed-wedge bonds, elements, formal charges, benzene and 3–8-membered
  rings, reaction arrows, plus signs, text labels, and an eraser. Click to grow zigzag chains along the widest angle,
  drag in 15° increments, click bonds to cycle bond order, or hover and press hotkeys (`C`, `N`, `O`, `S`, `P`, `F`,
  `I`, `H`, `L` for Cl, `B` for Br, `+`/`-` for charge, `1`/`2`/`3` for bond order). Includes selection, move, delete,
  undo/redo, layout cleanup, automatic implicit hydrogens (`HO–`, `NH₂`), live formula/MW/exact-mass/composition
  readout, 3D conformer generation, and export to CDX, CDXML, MOL, or images.
- **Round-trip editing with DotAny Text**: DotAny Text can send embedded ChemDraw objects from Word documents directly
  to Molecule for editing and receive the updated structure back (see **Document hand-off** below).
- **3D visualization & navigation**: Orbit with left mouse button, pan with middle/right button, zoom toward cursor,
  double-click an atom to focus its group (or empty space to reset). Render as Cartoon (proteins/nucleic acids), Ball &
  Stick, Spacefill, or Molecular Surface; color by Element, Chain, Secondary Structure, Rainbow, or B-factor. Multi-
  model NMR files display a model slider. Print or copy the active view as an image from the File menu.
- **Measurement (`M`)**: Click 2 atoms for distance, 3 for bond angle, or 4 for IUPAC signed dihedral angle (a 5th
  click resets; `Esc` exits).
- **Structure, binding sites & selection**: Browse chains, ligands, ions, water, and hydrogens; focus or hide groups;
  inspect any ligand's binding site (all residues within 5 Å plus hydrogen bonds, cycling across copies on repeat
  clicks); toggle asymmetric unit vs. biological assemblies, backbone-only mode, and depth cueing; select by chain,
  residue range, or spatial proximity (`Shift`-click adds residues) to highlight, isolate, or hide.
- **2D / 3D switching**: Available for ChemDraw files and single-molecule SDF/MOL files. ChemDraw opens in 2D (pan,
  zoom, double-click to fit, click individual molecules in reactions/pages to highlight and view in 3D, `Esc` to
  deselect); 3D SDF/MOL files project cleanly to 2D with folded hydrogens, while flat 2D SDF/MOL files auto-generate 3D
  conformers on open.
- **Info panel**: Displays format, title, active assembly/model, experimental method and resolution, atom/residue/
  chain/helix/strand/ligand/water/record/model counts, bounding box, unit cell and space group, and (for small
  molecules) formula, molecular weight, exact monoisotopic mass, molecule count, and file size.

## Building

From this directory, with Node.js and stable Rust (MSVC toolchain on Windows):

```powershell
npm ci
npx tauri build --no-bundle
```

This runs `node scripts/build.mjs` (extending `shared/scripts/build.mjs` to copy Indigo WebAssembly and OpenChemLib
tables into `dist/chem/`, append Indigo's embedded library licenses from `licenses/indigo/` to `src/notices.generated.js`
via `shared/scripts/notices.mjs`, and generate `src/icons.js` from `lucide-static`), then compiles `dotany-molecule.exe`
into `<CARGO_TARGET_DIR>/release/` (default `src-tauri/target/release/`). macOS `.app` bundles, `Info.plist`, and
`lproj/` localization directories are built by `shared/scripts/mac-release.mjs` and `shared/scripts/mac-plist.mjs`.

## Project Structure

**Rust backend** (`src-tauri/src/app.rs`): Tool definition (`TOOL`) and Tauri IPC commands (all format parsing runs in
the frontend):

- `read_molecule`: Returns raw file bytes (keeping `.gz` compressed for frontend unpacking), returning `missing`,
  `refused` (non-structure extensions such as `photos.tar.gz`), or `damaged` on failure.
- `adopt_molecule`: Registers a successfully parsed file as the window's open file (file-watched and added to Recent
  Files).
- `save_molecule`: Atomically writes frontend-generated output bytes, adding structure files (not image snapshots) to
  Recent Files.
- `hand_off` & `hand_back`: Manages embedded-structure round-trip hand-offs with sibling tools.

**Shared crate**: `dotany-base` (`../shared/rust`) provides window chrome, atomic saves, settings, recent files, file
watching, fonts, and OS abstractions.

**Frontend** (`src/`):

- `main.js`: Window controller, dock, measurement UI, Structure and Info panels, selection logic, and open/save flows.
- `viewer.js`: three.js scene, lighting, camera controls, raycasting, representation cross-fades, and PNG rendering.
- `molecules.js`: Unified structure parsers, bond perception, secondary-structure assignment, representation builders,
  and PDB/mmCIF/SDF/XYZ writers.
- `chem.js` & `chem-worker.js`: Small-molecule chemistry powered by Indigo (ChemDraw I/O, 2D layout, SVG/PDF rendering)
  and OpenChemLib (3D conformer generation, formula/mass). Runs in a lazy-started web worker so heavy conformer
  generation never blocks the UI.
- `sketch/`: 2D editor — `model.js` (chemical graph operations and Ketcher JSON round-trip with Indigo), `render.js`
  (SVG renderer), `editor.js` (pointer/keyboard tools and undo stack).
- `backend.js`: Rust IPC wrappers. `lang/`: Tool-specific translations.
- Shared UI from `shared/web` (`@dotany/web/...`): Window chrome, menus, settings, Save As dialog, shortcuts, gestures,
  audio feedback, shared translations, and license notices. `shared/web/family.css` loads before `src/styles.css`.

## Architecture

- **Document hand-off**: A calling app (such as DotAny Text) creates a dedicated temp directory containing
  `hand-off.json` (`{"from": "<document name>"}`) alongside `结构式.cdx` (or an empty `结构式.cdxml` for a new
  structure) and opens it in Molecule. Molecule launches in editor mode titled after the host document with a **Save to
  Document** action, which writes `结构式-new.cdx`, `结构式-new.png` (transparent render), `结构式-new.json`
  (`{"width", "height"}` in points at ACS 14.4 pt bond scale), and finally an empty `done` sentinel before closing.
  `hand_back` strictly restricts writes to those exact filenames inside a validated hand-off directory.
- **Parsing**: Gzipped files unpack with `fflate`, selecting the parser by the inner extension. All readers emit a
  uniform representation (atoms, per-model coordinates, explicit bonds, metadata, secondary structure, cell, and
  assemblies). `adopt_molecule` runs only after successful parsing.
- **Bond perception**: Formats without explicit bonds (PDB, mmCIF, XYZ) infer bonds via spatial hashing in linear time
  when atoms lie within covalent-radius sum + 0.45 Å. Inter-residue bonds restrict strictly to backbone links (`C–N`,
  `O3'–P`) so neighboring side chains never fuse.
- **Cartoon & surface geometry**: Secondary structure reads from file annotations when present or derives from backbone
  φ/ψ dihedral angles with short-run smoothing; spline ribbons break cleanly at chain gaps and orient via carbonyl
  vectors. Molecular surfaces compute Gaussian van der Waals isosurfaces via marching cubes on an adaptive grid scaled
  to keep large proteins within a few million cells.
- **Biological assemblies**: Constructed from mmCIF (`_pdbx_struct_assembly_gen` / `_pdbx_struct_oper_list`) or PDB
  `REMARK 350` symmetry operators; when the first biological assembly differs from the asymmetric unit, it displays by
  default.
- **Rendering**: On-demand frames with smooth representation cross-fades. Depth cueing inverses tone mapping on the
  theme background color so distant atoms blend seamlessly; measurement lines and hydrogen bonds follow theme ink.
  three.js and readers lazy-load after window initialization.
- **2D ChemDraw & Indigo**: Indigo parses CDX (base64) and CDXML (text) into Ketcher JSON for molfile analysis/3D/SDF
  while rendering full multi-object drawings directly. Viewport SVGs remap black ink to the theme text color while
  exports stay pure black. OpenChemLib builds deterministic single conformers (fixed RNG seed) and computes masses with
  implicit hydrogens after kekulizing aromatic bonds. Multi-molecule click hit-testing aligns per-molecule Ketcher
  highlights onto the rendered SVG via consensus line translation (with fallback glyph matching for superatoms like
  `NaOH`; standalone text nodes are excluded). Indigo's 12 MB WebAssembly loads lazily only when a 2D/small-molecule
  file is opened, never during protein viewing.
- **Writing**: Saving in the original format with the original model and assembly active writes the source bytes
  verbatim; all other exports serialize from the internal structure via atomic `save_molecule`.

## Platform Notes

- **Windows**: Runs one process per window with a custom title bar (`windows-app-manifest.xml` enables Windows 10/11
  Snap Layouts).
- **macOS**: Runs as a single multi-window process. Trackpad gestures support two-finger orbit, `Shift` + two-finger
  pan, and pinch-to-zoom (mouse wheel zooms).

## Credits

The initial macromolecular readers and cartoon math (φ/ψ angles, spline interpolation, ribbon sweep) started from code
contributed by `shurena837-afk` in pull request #3 (MIT), subsequently rewritten around a unified structure model with
chain-break handling. Rendering uses [three.js](https://threejs.org) (MIT) and gzip decompression uses
[fflate](https://github.com/101arrowz/fflate) (MIT). ChemDraw I/O and 2D rendering use
[Indigo](https://github.com/epam/Indigo) (EPAM, Apache-2.0, with embedded libraries documented in `licenses/indigo/`);
3D conformer generation and molecular properties use [OpenChemLib](https://github.com/cheminfo/openchemlib-js)
(BSD-3-Clause). Full license texts are included in the in-app License dialog.
