# DotAny Molecule — Molecular Structure Viewer (PDB, mmCIF, SDF, MOL2, XYZ, ChemDraw)

> Part of [DotAny](../README.md) · [Website & Live Demo](https://dotany.app/) · [Download](https://github.com/Waldsatte/DotAny/releases)

DotAny Molecule opens a molecular structure, a protein from the Protein Data Bank or a small molecule, and lets you look
at it: draw it as a cartoon, balls and sticks, filled space or a surface, colour it, build its biological assembly,
step through its NMR models, visit a ligand's binding site, measure distances and angles, select residues, read its
facts, and save it in another format or as a picture. A small molecule can also be seen as chemists draw it, flat,
and a ChemDraw file opens that way. The file is left alone until you save. It is a [Tauri 2](https://tauri.app)
program: a page in `src/` (plain JavaScript, [three.js](https://threejs.org), [Indigo](https://github.com/epam/Indigo)
and [OpenChemLib](https://github.com/cheminfo/openchemlib-js), built with esbuild) and a Rust program in `src-tauri/`. It runs on Windows (on Microsoft Edge WebView2) and on the Mac. The folder
is `molecule/`, the crate `dotany-molecule` and the program `dotany-molecule.exe`.

## What it opens and saves

| Format | Extensions | Opens | Can be saved as |
|---|---|---|---|
| PDB | `.pdb`, `.ent`, `.pdbqt` | yes: atoms, models, helices and sheets, biological assemblies (`REMARK 350`) | PDB, mmCIF, SDF, XYZ |
| mmCIF (PDBx) | `.cif`, `.mmcif` | yes: atoms, models, helices and sheets, biological assemblies, unit cell | PDB, mmCIF, SDF, XYZ |
| MDL SDF, MOL | `.sdf`, `.sd`, `.mol` | yes, V2000 and V3000, with its bonds; further records of the same molecule become models | PDB, mmCIF, SDF, XYZ |
| Tripos MOL2 | `.mol2` | yes, with its bonds | PDB, mmCIF, SDF, XYZ |
| XYZ | `.xyz` | yes; every frame of the same atoms becomes a model | PDB, mmCIF, SDF, XYZ |
| ChemDraw | `.cdxml`, `.cdx` | yes, as a drawing: its molecules, arrows, text and colours | CDX, CDXML, MOL, SVG, PDF, PNG, SDF; its molecule's 3D structure as PDB, mmCIF, XYZ |

Each of them may also be gzipped (`1abc.cif.gz`, as the Protein Data Bank serves them); it is unpacked on reading and
saved unpacked. SDF holds a structure of at most 999 atoms and 999 bonds, the limit of the V2000 table it is written in; above that it is
listed but can't be chosen. A molecule with a flat drawing (a ChemDraw file, or one small molecule) offers every
format in either view: the drawing's SVG and PDF while 3D is shown, its 3D structure while the drawing is shown (from a
drawing of several molecules, the one picked), each saved as a copy. PNG is a picture of the view that is shown.
What is written is what is shown: the assembly that is built and the model that is chosen.

A picture of the stage can be saved as a PNG from the same card, at 1080, 2160 or 4320 pixels high, with or without a
transparent background; it is not a structure, so it does not go on the recent list. In the flat view the picture is
the drawing, in black: SVG and PDF at the sizes of the ACS 1996 style most chemistry journals ask for (14.4 pt bonds),
or PNG.

A CIF that describes a small-molecule crystal (a unit cell and fractional coordinates, not a model's Cartesian ones) is
refused with a notice. Nothing is fetched from the network, and trajectories (DCD, XTC and the like) are not read.

## What you can do

Draw a structure, or change one that is open (the pen in the dock of the flat view; New starts an empty one). The dock
holds the drawing tools: single, double and triple bonds, wedges and hashed wedges, the common elements and the rest from
a menu, positive and negative charges, benzene and rings of three to eight atoms, reaction arrows, plus signs and
words, and an eraser. A click with a bond tool grows a bond from an atom the way chemists draw them (a zigzag chain, the
widest gap), a drag draws it where the pointer goes in 15° steps, and a click on a bond steps it from single to double
to triple; a ring stands alone, hangs from the end of a chain or fuses onto a bond. Over an atom, a letter key makes it
that element (C, N, O, S, P, F, I, H, L for Cl, B for Br) and + or − charges it; over a bond, 1, 2 or 3 sets its order.
Select, move and delete, undo and redo, and tidy the drawing up. Hydrogens are written where a chemist writes them (HO–,
NH₂); the info panel gives each structure's formula, molecular weight, exact mass and composition as it is drawn. Done
draws it as the file will hold it and gives it a 3D shape. The drawing is saved as ChemDraw's CDX or CDXML (which
ChemDraw opens and edits), as a molfile, or as a picture.

A drawing can also come from another program to be edited and go back to it: DotAny Text sends a ChemDraw structure of
a Word document here (see "Handing a drawing back" below).

Print the view, or copy it as a picture from the file menu (a 2D drawing as its line art on white). Turn the structure
with the left button, move it with the middle or right button, and zoom with the wheel towards the pointer; double-click an atom to bring its group into view, or empty space to see the whole structure. Draw it as a
cartoon (proteins and nucleic acids), balls and sticks, filled space or a surface, and colour it by element, chain,
secondary structure, a rainbow along each chain or B-factor. A file with several models (NMR) gets a slider to step
through them.

Measure (`M`): click two atoms for their distance, three for an angle, four for a dihedral (signed as IUPAC defines it);
a fifth click starts again. `Esc` stops measuring.

The structure panel lists what the file is made of: its chains, ligands, ions, water and hydrogens. A row can be
focused or hidden, and a ligand's binding site shown: the ligand and every residue within 5 Å of it, with its hydrogen
bonds drawn; asking again moves to the next copy of the same ligand. Above the list, a structure with biological
assemblies can be shown as the file's asymmetric unit or as any assembly. Below it, the backbone alone can be shown,
and depth cueing fades what is far into the background. The selection takes a chain, a range of residues or the
residues within a distance of what is selected (Shift-click adds an atom's residue), and marks them, shows only them or
hides them.

The flat view (`2D` in the dock) is offered for a ChemDraw file and for an SDF or MOL file of one small molecule. A
ChemDraw file opens in it, drawn as it was drawn; an SDF or MOL file with depth is laid out flat, with hydrogens folded
into their atoms' labels. Its lines follow the theme. Drag to move the drawing, scroll to zoom, double-click to fit it.
A ChemDraw file of one molecule can be turned to `3D`, where it gets a 3D shape built from the drawing the first time
it is shown. In a reaction or
a page of several molecules, a click picks one molecule, which is drawn again over the page in the accent colour and
shown alone in `3D`; a click on empty paper or `Esc` lets it go. An SDF or MOL file drawn flat (every z zero) opens in 3D with a shape built the
same way.

The facts panel shows the format, title, what is shown, the experimental method and resolution, atoms, residues,
chains, helices and strands, ligands, waters, records, models, the bounding box, the unit cell and space group, the
formula, molecular weight and exact (monoisotopic) mass for a small molecule (in a drawing of several, for the one
picked), the number of molecules in a drawing, and the file size.

## Building

From this folder, with Node.js and Rust stable (on Windows, the MSVC toolchain):

```powershell
npm ci
npx tauri build --no-bundle
```

This builds the page (`node scripts/build.mjs`, which writes `dist/` and copies Indigo's WebAssembly and OpenChemLib's
tables into `dist/chem/`) and then the program, `dotany-molecule.exe` in
`release/` under Cargo's target folder (`CARGO_TARGET_DIR` if set, otherwise `src-tauri/target`). The page build is the
family's, `shared/scripts/build.mjs`. `src/icons.js` is written by the page build from `lucide-static`, and
`src/notices.generated.js`, the licence notices the program shows, by `shared/scripts/notices.mjs`; the licences of the
libraries compiled into Indigo's WebAssembly are kept in `licenses/indigo/` and added to them by `scripts/build.mjs`. The Mac's
application and its `Info.plist` and `lproj/` folders are made by `shared/scripts/mac-release.mjs` and
`shared/scripts/mac-plist.mjs`.

The tests are in `test/` (see `test/README.md`): `npm run test:readers`, `npm run test:chem` and `npm run test:copy`
run in Node alone;
`npm run test:e2e` drives the built program.

## Where things are

**The program** (`src-tauri/src/app.rs`): what makes Molecule itself (`TOOL`) and the three commands the page calls:

- `read_molecule` hands the page a structure file's bytes, whole (a gzipped one as it is). It answers `missing`,
  `refused` (a name without a structure extension, `photos.tar.gz` for example) or `damaged` when it can't.
- `adopt_molecule` makes a file the page has read the window's open file: watched, and first in the recent list.
- `save_molecule` writes the bytes the page made to the path it names, through an atomic write, and puts the file on
  the recent list unless it is a picture.
- `hand_off` and `hand_back`: a drawing another program handed over, and the files it is handed back in (below).

It reads no format: that is the page's work.

**Shared with the rest of DotAny:** `dotany-base` (`../shared/rust`): the window, atomic saves, settings, recent files,
the watcher that notices when another program changes the file, fonts and the platform layer.

**The page** (`src/`):

- `main.js`: the window, the dock, the measuring marks, the structure and facts panels, the selection, opening and
  saving.
- `viewer.js`: the stage: the three.js scene, the soft light, the camera and its controls, hit tests, the cross-fade
  between two drawings and the picture of the stage.
- `molecules.js`: reading each format into one shape (atoms, models, bonds, assemblies), finding bonds, secondary
  structure and the groups of the panel, drawing that shape in each way and colour, and writing PDB, mmCIF, SDF and
  XYZ.
- `chem.js`: small molecules as chemists draw them: reading ChemDraw files, laying out, folding hydrogens, drawing and
  exporting (Indigo), the 3D shape from a flat drawing and the formula and masses (OpenChemLib). It runs in a worker,
  `chem-worker.js`, started only for a small molecule, so a 3D shape that takes seconds never stops the window;
  `main.js` asks it through `C`, whose calls answer with promises.
- `sketch/`: the structure editor. `model.js` holds a drawing as atoms, bonds, arrows, plus signs and words, with the
  edits (growing bonds, rings, charges, valences) and the round trip through Ketcher's JSON that Indigo reads and
  writes; `render.js` draws it as SVG; `editor.js` is the pointer, the keys, the tools and undo.
- `backend.js`: the calls to the Rust side. `lang/`: Molecule's words in each language, added to the family's.
- From `shared/web` (`@dotany/web/…`): the window's frame and top bar, menus, settings and the Save As card, keys,
  gestures, sound, and the family's words and licences. `shared/web/family.css` comes first in the built stylesheet;
  `src/styles.css` only adds to it.

## How it works

**Handing a drawing back.** A program that wants a structure drawn makes a folder of its own, writes `hand-off.json`
there (`{"from": "<the document's name>"}`) and the drawing beside it (`结构式.cdx`, or an empty `结构式.cdxml` for a new
one), and opens that drawing here. Molecule opens it in the editor, names the window after the document and shows Save to
Document. Save to Document writes, in this order, `结构式-new.cdx`, `结构式-new.png` (the picture, transparent) and `结构式-new.json`
(`{"width", "height"}`: its size on paper in points, at the 14.4 pt bond of the ACS style), then an empty `done`, and
closes the window. `hand_back` writes only those names, and only into a folder that holds a hand-off.

**The page reads the structure.** `read_molecule` hands the page the file's bytes. A gzipped file is unpacked with
fflate, and the reader is picked by the extension in front of `.gz`. Every reader answers the same shape: the atoms
(name, element, residue, chain, B-factor, hetero or not), one array of positions per model, the bonds where the file
gives them, and the title, method, resolution, helices, sheets, cell and assemblies where it has them. Only once the
page has read it does it call `adopt_molecule`.

**Bonds.** A file without bonds (PDB, mmCIF, XYZ) gets them from distances: two atoms are bonded when they are closer
than their covalent radii and 0.45 Å, found through a grid so a large structure takes linear time. From one residue to
the next only the backbone bonds (C to N, O3' to P), so side chains never fuse with their neighbours.

**The cartoon.** Helices and strands are the file's when it names them; otherwise each residue's phi and psi angles
decide, and runs too short to be a helix or a strand are smoothed away. Each chain is cut where the model has a gap,
and the ribbon is a spline through the trace atoms, its flat side turned by the carbonyl.

**The surface** is the level set of a sum of Gaussians around each atom's van der Waals radius, triangulated with
marching cubes on a grid whose spacing grows with the structure, so a large protein stays within a few million cells.

**Assemblies** are built from the file's operators (mmCIF's `_pdbx_struct_assembly_gen` and `_pdbx_struct_oper_list`,
PDB's `REMARK 350`): each named chain is copied and moved by each operator. The file's own first assembly is shown when
it differs from the asymmetric unit.

**The stage** draws only when something has changed, and a change of drawing fades from the old one to the new.
Depth cueing is fog whose colour is the page's background run backwards through the tone mapping, so far atoms fade
into exactly the colour behind them. Measuring lines and hydrogen bonds are drawn in the page's text colour and follow
the theme. three.js, the stage and the readers are loaded after the empty window is ready rather than with it.

**Drawings.** Indigo reads a ChemDraw file (CDX as base64, CDXML as text) into Ketcher's JSON; the molecules in it
become one molfile, for the facts, the 3D shape and SDF, while the drawing itself, with its arrows and text, is drawn
again from the file. The page's SVG has its black turned into the text colour, so it follows the theme; the saved
pictures keep it black. OpenChemLib builds the 3D shape (one conformer, the same seed every time, so a file always
opens to the same shape) and gives the formula and masses, counting the hydrogens a drawing leaves implicit; aromatic
bonds are written as alternating single and double bonds first, which OpenChemLib needs. To find each molecule of a
drawing on the page, each is drawn once more from Ketcher's JSON, highlighted; that drawing may lay things out apart
from the file's, so the highlighted lines are moved to where the same lines lie on the page (the shift most of them
agree on), and their box is what a click hits. A label Indigo won't highlight (an abbreviation such as NaOH) is found
by drawing that molecule spelled out and taking the page's glyphs in the same place, if there are as many as the
label has letters; otherwise that molecule can't be picked. A word ChemDraw keeps as a node of its own comes in as a
one-atom molecule named by the word, and is left out of the molecules. Indigo's 12 MB of WebAssembly
is fetched the first time a drawing is read or drawn, so a protein never loads it.

**Writing.** Saving in the file's own format, while the file's own model and assembly are shown, writes the original
bytes, so nothing the readers skip is lost. Anything else is written from the shape: PDB and mmCIF with residues,
chains and B-factors, SDF with bonds and their orders, XYZ with elements and positions alone. Bytes the page made are
written whole by `save_molecule`, through an atomic write.

## Windows and the Mac

- **Windows.** Each structure opens in a program of its own, with one window. The window has no system title bar: the
  page draws the top bar and its buttons. `windows-app-manifest.xml` declares Windows 10 and 11 support, which Windows
  requires before it shows the snap layouts over the maximise button.
- **The Mac.** One program shows each structure in a window of its own, each drawn by its own page. On a trackpad two
  fingers turn the structure, `Shift` with two fingers moves it, and a pinch zooms about the fingers; a mouse keeps the
  wheel zoom.

## Credits

The structure readers started from code contributed by shurena837-afk (GitHub) in pull request #3, MIT, as did the
cartoon's maths (phi and psi, the spline, the ribbon's sweep); both were rewritten for one shape of structure, with
chain breaks handled. three.js (MIT) draws the stage and fflate (MIT) unpacks gzipped files. Indigo (EPAM, Apache-2.0)
reads and draws ChemDraw files, with the libraries listed in `licenses/indigo/`; OpenChemLib (BSD-3-Clause) builds 3D
shapes and gives formulas. Their licences are among the notices the program shows.
