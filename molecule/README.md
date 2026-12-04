# DotAny Molecule

DotAny Molecule opens a protein or a small molecule and lets you look at it: turn it, pick a chain, colour it by
element, by chain or by temperature factor, choose ball-and-stick or space-filling, and save a picture of the stage.
It is read only: the file is never written back, and nothing on disk is changed.

It is a [Tauri 2](https://tauri.app) program: a page in `src/` (plain JavaScript and [three.js](https://threejs.org), built
with esbuild) and a Rust program in `src-tauri/`. The folder is `molecule/`, the crate `dotany-molecule`, the
program `dotany-molecule.exe`; the name people see is DotAny Molecule.

![Crambin (1CRN) as a cartoon: helices in red, strands in gold, loops in grey](docs/cartoon-1crn.png)

## What it opens

| Format | Extensions | Opens | Can be saved as |
| :--- | :--- | :--- | :--- |
| PDB | `.pdb`, `.ent` | yes, text or gzipped (`.pdb.gz`) | — |
| gzip holding a PDB | `.gz` | yes, what is inside it | — |
| DCD trajectory | `.dcd` | yes, paired with the open structure | — |
| AMBER text trajectory | `.trj` | yes, paired with the open structure | — |
| A picture of the stage | — | — | PNG, at 1080, 2160 or 4320 pixels high, with or without a transparent background |

A trajectory has no topology of its own: open the PDB first, then drop the trajectory on the window (or open it; the
window stays on the structure). The atoms must be in the same order and number as the PDB's. An NMR file whose models
are all in one PDB needs no second file: every model becomes a frame. Gromacs XTC and TRR are recognised and refused
with a word about what is coming; so is AMBER's NetCDF form.

Only the first model of an NMR file is shown; the facts panel says how many the file holds. Alternate locations are
read as the `A` conformer. Hydrogens are left out of the drawing (most X-ray files have none anyway); the reader
can be asked for them (`readStructure(bytes, name, { hydrogens: true })`).

## What you can do

Turn the structure with the left button, move it with the middle or right button, and zoom with the wheel towards the
pointer. Jump to a perspective, front, side or top view; `R` comes back to the whole structure. Show it by
element, by chain or by temperature factor; as balls and sticks, as space-filling spheres, as clay or as a wireframe.
Draw it as balls and sticks, space-filling spheres, or a cartoon: a simplified DSSP over the backbone turns phi and
psi into helices and strands, a spline through the CA atoms carries a ribbon, and a strand widens into an arrow at its
end. Play a trajectory with Space, scrub it with the slider, or step through an NMR file's models.

A selection panel takes a chain and a residue range, or grows the atoms already chosen by a distance in angstroms; the
chosen atoms can be hidden, or be the only ones left (with the rest faded, never deleted).

The chains panel lists every chain: pick one and the rest fades back, or use the eye on a row to take the chain out of the
picture altogether (its ribbon goes with it). The facts panel hides waters, hydrogens and ligands, or keeps only the
backbone, which is what makes a structure of sixty thousand atoms readable. The facts panel says the format, the title, the
atoms, residues and chains, the models, the frames, the trajectory's format, the waters, the resolution, the secondary
structure, the bounding size, the unit cell and the file size.

A sample structure, crambin, is in `test/samples/1crn.pdb`: open it, then try the cartoon, the chains panel and a
picture.

## Building

From this folder, with Node.js and Rust stable (on Windows, the MSVC toolchain):

    npm ci
    npx tauri build --no-bundle

This builds the page (`node scripts/build.mjs`, which writes `dist/`) and then the program,
`dotany-molecule.exe` in `release/` under Cargo's target folder (`CARGO_TARGET_DIR` if set, otherwise
`src-tauri/target`). It sits at the top of the repository, beside `model/`, and builds from `../shared/` like
every other tool.

## Where things are

**The program** (`src-tauri/src/app.rs`): what makes Molecule itself (`TOOL`) and the commands the page
calls (`read_structure`, `adopt_structure`, `save_picture`). It reads no format: that is the page's work.

**Shared with the rest of DotAny:** `dotany-base` (`../shared/rust`): the window, atomic saves, settings, recent files,
the watcher that notices when another program changes the file, fonts and the platform layer.

**The page** (`src/`):

- `main.js`: the window, the dock, the chains and facts panels, opening and saving a picture.
- `pdb.js`: reading a PDB (or the gzip holding one) into atoms and bonds, then into a three.js scene: one
  instanced sphere mesh, one instanced cylinder mesh for the bonds, water apart. `parsePdb` and `inferBonds` are
  plain functions, so a trajectory reader can feed the same scene later: positions in, geometry out.
- `cartoon.js`: the secondary structure guess, the spline through the CA atoms, and the ribbon geometry.
- `traj.js`: DCD and AMBER text trajectories, frame by frame; the sniffer that tells them apart.
- `viewer.js`: the stage: the three.js scene, the soft light, the camera and its controls, the display modes, the
  picture of the stage. It is DotAny 3D's stage, with two small changes: it takes the scene's box from
  `root.userData.box` (three.js cannot read a box off instanced matrices) and it lets a scene ask for no shadows.
- `backend.js`: the calls to the Rust side. `lang/`: Molecule's words in each language, added to the family's.
- From `shared/web` (`@dotany/web/…`): the window's frame and top bar, menus, settings and the Save As card, keys,
  gestures, sound, and the family's words and licences. `shared/web/family.css` comes first in the built stylesheet;
  `src/styles.css` only adds to it.

## How it works

**The page reads the structure.** `read_structure` hands the page the file's bytes whole; the page opens a gzip if
that is what it is, reads the PDB, builds the scene, and only then calls `adopt_structure`, which makes it the window's
open file, watched and first in the recent list.

**Bonds.** What `CONECT` says comes first; the rest is inferred from the distance between atoms whose covalent radii say
they touch (1.25 x the sum, at most 2.3 A). A grid of 2.9 A cells keeps this linear in the number of atoms, so a
structure of a hundred thousand atoms opens in about a second.

**The stage** draws only when something has changed. The display modes are the family's: colours of their own, a clay
override, or a wireframe over a plain fill. A structure over a few thousand atoms casts no shadows.

## What is next

Gromacs XTC and TRR, and AMBER's NetCDF form, streamed a frame at a time rather than read whole. A trajectory that
carries its own topology (PSF, GRO) would let it open without a PDB beside it.
