// Gromacs TRR: the uncompressed trajectory (XDR, big-endian). Every frame repeats the header, so a frame's offsets are
// found by walking it; x comes after the box and the optional virial, pressure, top and symmetry blocks.

const MAGIC = 1993;

const FIELDS = ['ir', 'e', 'box', 'vir', 'pres', 'top', 'sym', 'x', 'v', 'f'];

/** One frame's header at an offset: sizes in bytes, and the atom count. */
function header(view, o) {
  if (view.getInt32(o, false) !== MAGIC) return null;
  let p = o + 4;
  const slen = view.getInt32(p, false);
  p += 4;
  if (slen <= 0 || slen > 4096 || p + slen > view.byteLength) return null;
  p += (slen + 3) & ~3;
  const sizes = {};
  for (const f of FIELDS) {
    sizes[f] = view.getInt32(p, false);
    p += 4;
  }
  const natoms = view.getInt32(p, false);
  p += 4;
  const step = view.getInt32(p, false);
  p += 4;
  const nre = view.getInt32(p, false);
  p += 4;
  const time = view.getFloat32(p, false);
  p += 4;
  p += 4; // lambda
  return { sizes, natoms, step, nre, time, dataAt: p };
}

/** How many bytes one frame's data takes, given its sizes. */
function dataBytes(h) {
  const s = h.sizes;
  return h.nre * 4 + s.e + s.box + s.vir + s.pres + s.top + s.sym + s.x + s.v + s.f;
}

export function readTrr(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const first = header(view, 0);
  if (!first) throw new Error('trr');
  const natoms = first.natoms;
  const frames = [];
  let o = 0;
  while (o + 84 <= bytes.length) {
    const h = header(view, o);
    if (!h || h.natoms !== natoms) break;
    const xAt = h.dataAt + h.nre * 4 + h.sizes.e + h.sizes.box + h.sizes.vir + h.sizes.pres + h.sizes.top + h.sizes.sym;
    if (xAt + natoms * 12 > bytes.length) break;
    frames.push({ xAt, time: h.time });
    const next = h.dataAt + dataBytes(h);
    if (next <= h.dataAt) break;
    o = next;
  }
  if (!frames.length) throw new Error('trr');
  return {
    format: 'TRR',
    natoms,
    frames: frames.length,
    time: (i) => frames[i].time,
    coords(i) {
      const f = frames[i];
      const out = new Float32Array(natoms * 3);
      for (let a = 0; a < natoms * 3; a++) out[a] = view.getFloat32(f.xAt + a * 4, false);
      return out;
    },
  };
}
