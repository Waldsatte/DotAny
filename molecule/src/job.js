// What a dotany job (shared/web/job.js) is told about a structure, worked out without the stage: what kind of thing it
// is, and its facts in the shape the command answers them.

/** A chain molecule is a protein or a nucleic acid by what its backbone is traced through (src/molecules.js marks the
 *  residues of either as polymer): Cα atoms for amino acids, phosphorus for nucleotides. Anything else is a molecule. */
export function kindOf(mol) {
  if (!mol.polymerish) return 'molecule';
  let ca = 0,
    p = 0;
  for (const a of mol.atoms)
    if (a.polymer) {
      if (a.name === 'CA') ca++;
      else if (a.name === 'P') p++;
    }
  return p > ca ? 'nucleic' : 'protein';
}

/**
 * A structure's facts. mol: the structure as the window shows it; formula: its formula as the info panel gives it (or
 * nothing, as for a chain molecule or a drawing of several); residues: how many residues it has (a chain molecule's).
 */
export function infoOf(mol, { formula, residues } = {}) {
  const out = { kind: kindOf(mol) };
  if (formula) out.formula = formula;
  out.atoms = mol.atoms.length;
  if (mol.bonds) out.bonds = mol.bonds.length / 2;
  if (residues) out.residues = residues;
  const groups = mol.groups || [];
  const chains = groups.filter((g) => g.kind === 'chain').map((g) => g.id);
  if (chains.length) out.chains = chains;
  const ligands = groups.filter((g) => g.kind === 'ligand' || g.kind === 'ion').map((g) => g.id);
  if (ligands.length) out.ligands = ligands;
  if (mol.title) out.title = mol.title;
  return out;
}

/** The picture options a job may give (the card's sharpness and transparent background), over the card's own. */
export function pictureOptions(options, now) {
  const o = options || {},
    out = { ...now };
  if (['1080', '2160', '4320'].includes(String(o.size))) out.size = String(o.size);
  if (typeof o.transparent === 'boolean') out.transparent = o.transparent;
  return out;
}
