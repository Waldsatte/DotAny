// What a dotany job (shared/web/job.js) asks of a model, worked out without the stage: which views to draw, and the
// model's facts in the shape the command answers them.

/** The views a picture can be taken from (viewer.js VIEWS), in the order they are drawn when none are named. */
export const VIEW_NAMES = ['front', 'back', 'left', 'right', 'top', 'iso'];

/** The views a job asked for, each once, in its order; all of them when it named none. An unknown name is an error. */
export function viewsOf(asked) {
  if (asked == null || (Array.isArray(asked) && !asked.length)) return [...VIEW_NAMES];
  const list = (Array.isArray(asked) ? asked : String(asked).split(',')).map((v) => String(v).trim().toLowerCase());
  const bad = list.find((v) => !VIEW_NAMES.includes(v));
  if (bad != null) throw new Error(`no view named ${bad}`);
  return [...new Set(list)];
}

// numbers as a person would write them: a model's float noise (0.30000000000000004) is not a fact about it
const round = (v) => +Number(v).toPrecision(6);

/**
 * A model's facts. m: { format, unit, fixedUnit, size: [x, y, z] in the file's own numbers and axes, solid (solidOf's
 * answer, or nothing for a path, a cloud or a model too large to check), tris, parts: [{ name, tris }] }.
 * The unit is said only when the file says it; otherwise the numbers are the file's, in a unit it doesn't name.
 */
export function infoOf(m) {
  const closed = !!m.solid && m.solid.open === 0 && m.solid.nonManifold === 0;
  const out = { format: m.format };
  if (m.fixedUnit && m.unit) out.units = m.unit;
  out.size = { x: round(m.size[0]), y: round(m.size[1]), z: round(m.size[2]) };
  if (closed) out.volume = round(m.solid.volume);
  out.closed = closed;
  out.triangles = m.tris;
  out.parts = m.parts.map((p) => (p.tris ? { name: p.name, triangles: p.tris } : { name: p.name }));
  return out;
}

/** The picture options a save job may give (the card's sharpness and transparent background), over the card's own. */
export function pictureOptions(options, now) {
  const o = options || {},
    out = { ...now };
  if (['1080', '2160', '4320'].includes(String(o.size))) out.size = String(o.size);
  if (typeof o.transparent === 'boolean') out.transparent = o.transparent;
  return out;
}
