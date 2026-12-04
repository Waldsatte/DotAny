// Cartoon ribbons: a simplified DSSP over the backbone, a Catmull-Rom spline through the CA atoms, and an extruded
// ribbon with an arrow where a strand runs. The maths is plain JavaScript so it can be tested without three.js; only
// the last step touches THREE.

import * as THREE from 'three';

const HELIX = 0xc0574f;
const SHEET = 0xd8a63a;
const LOOP = 0x9aa0a6;

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const unit = (a) => {
  const l = len(a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** The angle of the plane through four points, in degrees; NaN when a point is missing. */
export function dihedral(a, b, c, d) {
  if (!a || !b || !c || !d) return NaN;
  const b1 = sub(b, a),
    b2 = sub(c, b),
    b3 = sub(d, c);
  const n1 = cross(b1, b2),
    n2 = cross(b2, b3);
  const m = cross(n1, unit(b2));
  const x = dot(n1, n2),
    y = dot(m, n2);
  // the sign that makes phi and psi read the way a Ramachandran plot does
  return (-Math.atan2(y, x) * 180) / Math.PI;
}

/** Runs of one letter shorter than a helix (three) or a strand (two) fall back to a loop. */
export function smoothRuns(raw) {
  const out = raw.slice();
  for (let i = 0; i < raw.length;) {
    let j = i;
    while (j < raw.length && raw[j] === raw[i]) j++;
    const run = j - i;
    if (raw[i] === 'H' && run < 3) for (let k = i; k < j; k++) out[k] = 'L';
    if (raw[i] === 'E' && run < 2) for (let k = i; k < j; k++) out[k] = 'L';
    i = j;
  }
  return out;
}

/** H, E or L for each residue, from phi and psi, with runs shorter than three (helix) or two (strand) called a loop. */
export function assignSS(residues) {
  const raw = residues.map((r) => {
    const phi = dihedral(r.Cprev, r.N, r.CA, r.C);
    const psi = dihedral(r.N, r.CA, r.C, r.Nnext);
    const helix = phi > -90 && phi < -30 && psi > -70 && psi < -10;
    const sheet =
      (phi > -160 && phi < -80 && psi > 100 && psi < 180) || (phi > -160 && phi < -80 && psi > -180 && psi < -150);
    return helix ? 'H' : sheet ? 'E' : 'L';
  });
  return smoothRuns(raw);
}

/** Catmull-Rom through the points, five samples a span: positions, tangents and the width at each sample. */
export function spline(points, widths, per = 5) {
  const n = points.length;
  if (n < 2) return [];
  const at = (i) => points[Math.min(n - 1, Math.max(0, i))];
  const wAt = (i) => widths[Math.min(n - 1, Math.max(0, i))];
  const out = [];
  for (let i = 0; i < n - 1; i++) {
    const p0 = at(i - 1),
      p1 = at(i),
      p2 = at(i + 1),
      p3 = at(i + 2);
    const w1 = wAt(i),
      w2 = wAt(i + 1);
    const last = i === n - 2;
    for (let s = 0; s < per + (last ? 1 : 0); s++) {
      const t = s / per,
        t2 = t * t,
        t3 = t2 * t;
      const f = (a, b, c, d) =>
        0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push({
        p: [f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1]), f(p0[2], p1[2], p2[2], p3[2])],
        w: w1 + (w2 - w1) * t,
        r: i + t,
      });
    }
  }
  for (let i = 0; i < out.length; i++) {
    const a = out[Math.max(0, i - 1)].p,
      b = out[Math.min(out.length - 1, i + 1)].p;
    out[i].t = unit(sub(b, a));
  }
  return out;
}

/** The four corners of the ribbon at each sample, carried along by the tangent so it never twists. */
export function sweep(samples, halfWidth, halfThick) {
  const up = [0, 1, 0];
  let normal = Math.abs(dot(samples[0].t, up)) > 0.9 ? [1, 0, 0] : up;
  const out = [];
  for (const s of samples) {
    const t = s.t;
    const proj = sub(
      normal,
      t.map((v) => v * dot(normal, t))
    );
    normal = len(proj) > 1e-6 ? unit(proj) : unit(cross(t, Math.abs(t[1]) > 0.9 ? [1, 0, 0] : up));
    const b = unit(cross(t, normal));
    const w = s.w * halfWidth,
      h = halfThick;
    out.push({
      t,
      n: normal,
      b,
      corners: [
        [s.p[0] + b[0] * w + normal[0] * h, s.p[1] + b[1] * w + normal[1] * h, s.p[2] + b[2] * w + normal[2] * h],
        [s.p[0] - b[0] * w + normal[0] * h, s.p[1] - b[1] * w + normal[1] * h, s.p[2] - b[2] * w + normal[2] * h],
        [s.p[0] - b[0] * w - normal[0] * h, s.p[1] - b[1] * w - normal[1] * h, s.p[2] - b[2] * w - normal[2] * h],
        [s.p[0] + b[0] * w - normal[0] * h, s.p[1] + b[1] * w - normal[1] * h, s.p[2] + b[2] * w - normal[2] * h],
      ],
    });
  }
  return out;
}

/** Each chain's residues in order, with the backbone atoms and whether the file named a helix or a strand. */
export function backbone(parsed) {
  const byChain = new Map();
  for (const a of parsed.atoms) {
    if (a.water || a.het) continue;
    const key = (a.chain || ' ') + '|' + a.resSeq + '|' + a.iCode;
    let res = (byChain.get(a.chain) || new Map()).get(key);
    const chainMap = byChain.get(a.chain) || new Map();
    byChain.set(a.chain, chainMap);
    if (!res) {
      res = { chain: a.chain, resSeq: a.resSeq, iCode: a.iCode, resName: a.resName };
      chainMap.set(key, res);
    }
    if (a.name === 'N') res.N = [a.x, a.y, a.z];
    else if (a.name === 'CA') res.CA = [a.x, a.y, a.z];
    else if (a.name === 'C') res.C = [a.x, a.y, a.z];
  }
  const chains = [];
  for (const [id, map] of byChain) {
    const list = [...map.values()].sort((p, q) => p.resSeq - q.resSeq || (p.iCode < q.iCode ? -1 : 1));
    for (let i = 0; i < list.length; i++) {
      list[i].Cprev = i > 0 ? list[i - 1].C : null;
      list[i].Nnext = i < list.length - 1 ? list[i + 1].N : null;
    }
    const ss = assignSS(list);
    list.forEach((r, i) => {
      r.ss = ss[i];
    });
    chains.push({ id, residues: list.filter((r) => r.CA) });
  }
  return chains.filter((c) => c.residues.length >= 2);
}

/** Ribbon geometry per chain: vertices, faces, colours and the residue each vertex belongs to. */
export function ribbonData(chains) {
  const out = [];
  for (const chain of chains) {
    const res = chain.residues;
    const pts = res.map((r) => r.CA);
    // a strand widens into its arrow over its last two residues, so the head is a wedge and not a fan
    const ends = res.map((r, i) => r.ss === 'E' && (i === res.length - 1 || res[i + 1].ss !== 'E'));
    const widths = res.map((r, i) => {
      if (r.ss === 'H') return 1.15;
      if (r.ss === 'E') {
        if (ends[i]) return 2.05;
        if (i + 1 < res.length && ends[i + 1]) return 1.55;
        return 1.0;
      }
      return 0.62;
    });
    const samples = spline(pts, widths, 6);
    if (samples.length < 2) continue;
    const swept = sweep(samples, 1.0, 0.12);
    const pos = [],
      idx = [],
      col = [],
      resOf = [];
    const colorOf = (r) => (r.ss === 'H' ? HELIX : r.ss === 'E' ? SHEET : LOOP);
    for (let i = 0; i < swept.length; i++) {
      const ri = Math.max(0, Math.min(res.length - 1, Math.round(samples[i].r)));
      const hex = colorOf(res[ri]);
      const cr = ((hex >> 16) & 255) / 255,
        cg = ((hex >> 8) & 255) / 255,
        cb = (hex & 255) / 255;
      for (const corner of swept[i].corners) {
        pos.push(corner[0], corner[1], corner[2]);
        col.push(cr, cg, cb);
        resOf.push(ri);
      }
    }
    for (let i = 0; i < swept.length - 1; i++) {
      const a = i * 4,
        b = (i + 1) * 4;
      const quad = (p, q) => idx.push(a + p, a + q, b + q, a + p, b + q, b + p);
      quad(0, 1);
      quad(1, 2);
      quad(2, 3);
      quad(3, 0);
    }
    out.push({ chain: chain.id, pos, idx, col, resOf, residues: res });
  }
  return out;
}

/** The ribbons of every chain, in one group, coloured by secondary structure until a scheme says otherwise. */
export function buildCartoon(parsed) {
  const chains = backbone(parsed);
  const data = ribbonData(chains);
  const group = new THREE.Group();
  group.name = 'cartoon';
  const material = new THREE.MeshStandardMaterial({
    vertexColors: true,
    side: THREE.DoubleSide,
    roughness: 0.55,
    metalness: 0.0,
    envMapIntensity: 0.9,
  });
  const parts = [];
  for (const d of data) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(d.pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(d.col, 3));
    geo.setIndex(d.idx);
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, material);
    mesh.name = 'ribbon';
    group.add(mesh);
    parts.push({ mesh, data: d });
  }
  const baseColors = parts.map((p) => p.data.col.slice());
  return {
    group,
    chains,
    setChainVisible(id, on) {
      for (const p of parts) if (p.data.chain === id) p.mesh.visible = on;
    },
    showAllChains() {
      for (const p of parts) p.mesh.visible = true;
    },
    paint(schemeName, chainId) {
      const gray = new THREE.Color(0xbfc2c6);
      for (let k = 0; k < parts.length; k++) {
        const p = parts[k],
          d = p.data;
        const attr = p.mesh.geometry.getAttribute('color');
        for (let v = 0; v < d.resOf.length; v++) {
          const r = d.residues[d.resOf[v]] || d.residues[0];
          let c = new THREE.Color(baseColors[k][v * 3], baseColors[k][v * 3 + 1], baseColors[k][v * 3 + 2]);
          if (schemeName === 'chain') {
            c = new THREE.Color(chainColor(d.chain));
            if (chainId != null && d.chain !== chainId) c.lerp(gray, 0.86);
          } else if (chainId != null && d.chain !== chainId) c.lerp(gray, 0.86);
          attr.setXYZ(v, c.r, c.g, c.b);
        }
        attr.needsUpdate = true;
      }
    },
    dispose() {
      for (const p of parts) {
        p.mesh.geometry.dispose();
      }
      material.dispose();
    },
  };
}

const CHAIN = [0x4a7ebb, 0xd98e3a, 0x5aa469, 0xc0574f, 0x8a6fb0, 0x3f9c9c, 0xb08a4a, 0x6b7b8c];
function chainColor(id) {
  let h = 0;
  for (let i = 0; i < (id || '').length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return CHAIN[h % CHAIN.length];
}
