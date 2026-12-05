// DotAny Molecule: a molecular structure on the family's page. The window around it, from the top bar to settings and
// the save card, is shared/web; the stage, the dock, measuring, the structure panel with its selection, and the facts
// are here.
import { createShell } from '@dotany/web/shell.js';
import { el, icon, root, reduce, sound } from '@dotany/web/shared.js';
import { T, num, size as sizeText } from '@dotany/web/i18n.js';
import { chips, toggleRow } from '@dotany/web/parts.js';
import { baseName } from '@dotany/web/paths.js';
import { canOpen as familyCanOpen } from '@dotany/web/backend.js';
import { inkfall } from '@dotany/web/inkfall-input.js';
import { LUCIDE } from './icons.js';
import * as own from './backend.js';
// three.js, the stage and the readers are loaded when a structure is opened, not with the empty window: they are most
// of the page, and the empty window doesn't draw anything with them. Once the window is ready and quiet they are loaded
// in the background, so opening the first structure doesn't wait for them
let viewer = null,
  THREE = null,
  M = null,
  enginePromise = null,
  prepared = null;
const loadEngine = () =>
  (enginePromise ||= Promise.all([import('./viewer.js'), import('./molecules.js')]).then(
    ([v, m]) => {
      THREE = v.THREE;
      M = m;
      return v;
    },
    (e) => {
      enginePromise = null;
      throw e;
    }
  ));

// the tool's own words in other languages: src/lang/<code>.json, added to the family's (shared/web/lang) by createShell
import en from './lang/en.json';
// English is always here; every other language is loaded when chosen (shared/web/i18n.js LANGS lists them)
const WORDS = {
  en,
  'zh-Hant': () => import('./lang/zh-Hant.json'),
  ja: () => import('./lang/ja.json'),
  ko: () => import('./lang/ko.json'),
  'es-419': () => import('./lang/es-419.json'),
  'pt-BR': () => import('./lang/pt-BR.json'),
  fr: () => import('./lang/fr.json'),
  de: () => import('./lang/de.json'),
};

// the structure formats, by extension, each also gzipped (1abc.cif.gz), as the Protein Data Bank serves them
const STRUCTURES = ['pdb', 'ent', 'pdbqt', 'cif', 'mmcif', 'sdf', 'sd', 'mol', 'mol2', 'xyz'];
const STRUCTURE_NAME = new RegExp(`.\\.(${STRUCTURES.join('|')})(\\.gz)?$`, 'i');
// the save card's formats. MOL2 opens but isn't written; a picture of the stage is one more, a copy that isn't the
// structure
const FORMATS = {
  pdb: { ext: '.pdb', label: 'PDB' },
  cif: { ext: '.cif', label: 'CIF' },
  sdf: { ext: '.sdf', label: 'SDF' },
  xyz: { ext: '.xyz', label: 'XYZ' },
  png: { ext: '.png', label: 'PNG', export: true },
  // never offered (formatsFor leaves them out): the card knows these two-part extensions, so a file opened as
  // 1abc.cif.gz is offered as 1abc, not 1abc.cif
  ...Object.fromEntries(STRUCTURES.map((x) => ['gz-' + x, { ext: `.${x}.gz`, label: x.toUpperCase() }])),
};
// which saved format is the file's own: PDBQT and ENT are written the way PDB is, MOL the way SDF is
const KIND = { pdb: 'pdb', cif: 'cif', sdf: 'sdf', mol: 'sdf', xyz: 'xyz' };
const MOVE = { duration: 240, easing: 'cubic-bezier(.2,.7,.2,1)' },
  GROW = { duration: 420, easing: 'cubic-bezier(.2,.7,.2,1)' };
const grouped = (n) => num(Math.round(n));
const money = (b) => sizeText(b, { zero: true, gb: true });
const ang = (d) => num(+d.toFixed(2)) + ' Å';
const deg = (a) => num(+a.toFixed(1)).replace('-', '−') + '°';
// the dihedral A–B–C–D: the turn about B–C from A to D, signed the way structural biology signs it (IUPAC)
function dihedral(a, b, c, d) {
  const b1 = b.clone().sub(a),
    b2 = c.clone().sub(b),
    b3 = d.clone().sub(c),
    n1 = b1.clone().cross(b2),
    n2 = b2.clone().cross(b3);
  return (Math.atan2(b2.length() * b1.dot(n2), n1.dot(n2)) * 180) / Math.PI;
}

// ---------- what's open ----------
// base: the structure as the file holds it. mol: what is shown, which may be the biological assembly the file
// describes. src: the bytes of the file the window is on, its format, and which assembly and model they hold
let opened = false,
  base = null,
  mol = null,
  asmAt = -1,
  src = null,
  fileSize = 0,
  openSeq = 0;
let rep = 'cartoon',
  scheme = 'element',
  hidden = new Set(),
  startHidden = new Set(),
  modelAt = 0,
  sel = null,
  selMode = '',
  backboneOnly = false,
  fogOn = true;
// with DOTANY_TEST set, shell.test.touch counts as a change the way an editing tool's edit would (DotAny Molecule only
// views, so nothing else makes one)
let edits = 0,
  savedAt = 0;

const shell = createShell({
  name: 'DotAny Molecule',
  icons: LUCIDE,
  words: WORDS,
  notices: () => import('./notices.generated.js'),
  dropTitle: '拖拽分子结构至此',
  fileKind: '分子结构',
  licences: [
    ['three.js', '三维渲染引擎', 'MIT'],
    ['fflate', 'GZIP', 'MIT'],
  ],
  formats: FORMATS,
  formatOf: () => (src && src.kind) || 'pdb',
  // SDF is a small-molecule format: its counts line holds three digits, so a protein doesn't fit
  formatsFor: () => ['pdb', 'cif', ...(sdfFits() ? ['sdf'] : []), 'xyz', 'png'],
  // the family looks only at what follows the last dot: a gzipped file that isn't a structure is refused here, before
  // anything unsaved is asked about
  canOpen: (path) => (STRUCTURE_NAME.test(baseName(path)) ? familyCanOpen(path) : 'refused'),
  cantOpen: {
    damaged: '文件已损坏，或并非有效的分子结构文件。',
    smallcif: '暂不支持小分子晶体 CIF 文件。',
  },
  open: openMolecule,
  show: (r) => hold(r._m, r.size),
  clear: goEmpty,
  dirty: () => edits !== savedAt,
  discard() {
    savedAt = edits;
  },
  estimate,
  save: saveTo,
  // the window is on the new file now: saving it again in its own format, as it is shown, writes the same bytes
  saved(r, fmt) {
    savedAt = edits;
    if (fmt === 'png' || !written) return;
    src = { kind: fmt, bytes: written.bytes, asm: asmAt, model: modelAt };
    fileSize = written.bytes.length;
    fillInfo();
  },
  saveRows,
  saveNote: (fmt) =>
    fmt === 'png'
      ? ''
      : sameFile(fmt)
        ? '完整保留原始结构数据。'
        : fmt === 'xyz'
          ? '仅保存元素与坐标，不含残基与化学键。'
          : fmt === 'sdf'
            ? '保存原子、坐标与化学键。'
            : '仅保存当前模型的原子与坐标，不含其他注释。',
  keys,
});
const { stage } = shell;

// ---------- the stage ----------
const over = el('div', 'm-over'),
  overSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
overSvg.setAttribute('class', 'm-svg');
over.appendChild(overSvg);
stage.appendChild(over);
// the dashed lines are drawn in the text colour and the depth cueing fades into the page, so both follow the theme
const onTheme = () => {
  if (!viewer) return;
  viewer.syncTheme();
  syncFogColor();
  if (mol) redraw(false);
};
new MutationObserver(onTheme).observe(root, { attributes: true, attributeFilter: ['data-theme'] });
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', onTheme);
// depth cueing: what is further back fades into the page, so the front of a busy structure reads first
let fog = null;
function syncFogColor() {
  if (!fog) return;
  // the picture is tone-mapped after the fog is mixed in, so the fog's colour is the one that comes out as the page's
  // own: three.js's neutral tone mapping, undone by a few steps of correction
  const want = new THREE.Color().setStyle(getComputedStyle(root).getPropertyValue('--bg').trim() || '#ECEBE7'),
    t = [want.r, want.g, want.b],
    c = [...t];
  const neutral = (v) => {
    const x = v.map((q) => q - (q < 0.08 ? q - 6.25 * q * q : 0.04)),
      peak = Math.max(...x),
      s = 0.76,
      d = 1 - s;
    if (peak < s) return x;
    const np = 1 - (d * d) / (peak + d - s),
      g = 1 - 1 / (0.15 * (peak - np) + 1);
    return x.map((q) => ((q * np) / peak) * (1 - g) + np * g);
  };
  for (let k = 0; k < 40; k++) {
    const o = neutral(c);
    for (let j = 0; j < 3; j++) c[j] = Math.max(0, c[j] + (t[j] - o[j]));
  }
  fog.color.setRGB(c[0], c[1], c[2]);
  viewer.dirty = true;
}
const lineColor = () =>
  new THREE.Color().setStyle(getComputedStyle(root).getPropertyValue('--text').trim() || '#151413').getHex();
// the stage itself, made the first time a structure is opened
async function stageReady() {
  const { Viewer } = await loadEngine();
  if (viewer) return;
  viewer = new Viewer(stage, reduce, prepared);
  prepared = null;
  stage.insertBefore(viewer.renderer.domElement, over);
  viewer.onFrame = () => drawOverlay();
  fog = new THREE.Fog(0xffffff, 1, 2);
  syncFogColor();
  // the fog starts just in front of the structure and is whole a little past its far side, wherever the camera is
  viewer.beforeDraw = () => {
    viewer.scene.fog = fogOn && mol ? fog : null;
    if (!viewer.scene.fog || !viewer.center) return;
    const d = viewer.camera.position.distanceTo(viewer.controls.target),
      r = viewer.radius;
    fog.near = Math.max(viewer.camera.near, d - r * 0.15);
    fog.far = fog.near + r * 2.4;
  };
  listen(viewer.renderer.domElement);
  hoverBox = new THREE.Box3Helper(new THREE.Box3(), 0xff6a00);
  selBox = new THREE.Box3Helper(new THREE.Box3(), 0x808080);
  hoverBox.layers.set(1);
  selBox.layers.set(1);
  hoverBox.material.depthTest = selBox.material.depthTest = false;
  hoverBox.material.transparent = selBox.material.transparent = true;
  viewer.helpers.add(hoverBox, selBox);
  hoverBox.visible = selBox.visible = false;
  syncPads();
}

// ---------- the panels: DotAny Image's, opened from the top bar ----------
const partsSide = shell.sidePanel('parts', 'parts', '结构'),
  infoSide = shell.sidePanel('info', 'info', '信息');
const partsBtn = document.getElementById('partsBtn');

// ---------- the dock ----------
const barBtn = (id, n, tip, run) => {
  const b = el('button', 'tb');
  b.type = 'button';
  b.id = id;
  b.innerHTML = icon(n);
  b.setAttribute('aria-label', tip);
  b.dataset.tip = tip;
  b.addEventListener('mousedown', (e) => e.preventDefault());
  b.addEventListener('click', () => {
    sound();
    run();
  });
  return b;
};
// a choice in the dock: Archive's chips with the sliding dark block
function pickGroup(opts, idp, pick) {
  const box = el('div', 'seg m-pick'),
    pl = el('i', 'pl');
  box.appendChild(pl);
  const btns = opts.map(([k, tx]) => {
    const b = el('button', 'sg', tx);
    b.type = 'button';
    b.id = idp + '-' + k;
    b.dataset.k = k;
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', () => {
      sound();
      pick(k);
    });
    box.appendChild(b);
    return b;
  });
  let cur = null,
    seen = false;
  const place = () => {
    const on = btns.find((b) => String(b.dataset.k) === String(cur));
    btns.forEach((b) => b.setAttribute('aria-pressed', String(b === on)));
    if (!on) {
      pl.style.opacity = 0;
      return;
    }
    if (!box.offsetParent) return;
    if (!seen || pl.style.opacity === '0') {
      pl.style.transition = 'opacity var(--t-1) var(--e-out)';
      seen = true;
    }
    pl.style.opacity = '';
    pl.style.transform = `translate(${on.offsetLeft}px, ${on.offsetTop}px)`;
    pl.style.width = on.offsetWidth + 'px';
    pl.style.height = on.offsetHeight + 'px';
    if (pl.style.transition) {
      void pl.offsetWidth;
      pl.style.transition = '';
    }
  };
  return {
    box,
    btns,
    place,
    set(v) {
      cur = v;
      place();
    },
    get value() {
      return cur;
    },
  };
}
const repPick = pickGroup(
  [
    ['cartoon', '卡通'],
    ['ball', '球棍'],
    ['space', '空间填充'],
    ['surface', '表面'],
  ],
  'rep',
  (k) => {
    if (k === rep) return;
    rep = k;
    repPick.set(k);
    redraw(true);
  }
);
const schemePick = pickGroup(
  [
    ['element', '元素'],
    ['chain', '链'],
    ['ss', '二级结构'],
    ['rainbow', '彩虹'],
    ['bfactor', 'B 因子'],
  ],
  'scheme',
  (k) => {
    if (k === scheme) return;
    scheme = k;
    schemePick.set(k);
    redraw(true);
  }
);
const measureBtn = barBtn('measureBtn', 'ruler', '测量 · M', () => setMeasure(!measuring));
measureBtn.setAttribute('aria-pressed', 'false');
const pill = el('div', 'pill m-dock'),
  pillRow = el('div', 'pill-row');
const schemeSep = el('i', 'sep'),
  measureSep = el('i', 'sep');
pillRow.append(repPick.box, schemeSep, schemePick.box, measureSep, measureBtn);
// an NMR file holds many models of one molecule: a row rises to step through them, the way DotAny 3D's does for an
// animation
const modelRow = el('div', 'pill-row m-row');
modelRow.id = 'modelRow';
const modelSlider = document.createElement('input');
modelSlider.type = 'range';
modelSlider.id = 'modelRange';
modelSlider.min = 1;
modelSlider.max = 1;
modelSlider.value = 1;
modelSlider.step = 1;
modelSlider.className = 'm-range';
modelSlider.setAttribute('aria-label', '模型');
modelSlider.addEventListener('input', () => setModelAt(+modelSlider.value - 1));
const modelNum = el('span', 'm-time dyn', '');
modelNum.id = 'modelNum';
modelRow.append(modelNum, modelSlider);
// the colour choice rises to this row when the dock's one row doesn't fit beside an open panel, in a longer language
// or a narrow window; it comes back down once the row fits again
const schemeRow = el('div', 'pill-row m-row m-scheme');
schemeRow.id = 'schemeRow';
modelRow.hidden = schemeRow.hidden = true;
pill.append(modelRow, schemeRow, pillRow);
shell.place(pill);
shell.translates(pill);
const panelW = () => (partsSide.classList.contains('on') || infoSide.classList.contains('on') ? 288 : 0);
const risen = () => (modelRow.hidden ? 0 : 48) + (schemeRow.hidden ? 0 : 48);
const syncPads = () => {
  if (viewer) viewer.setPad(panelW(), risen());
};
function dockGrow(change, timing = MOVE) {
  if (reduce) {
    change();
    return;
  }
  pill.getAnimations().forEach((q) => q.cancel());
  const w0 = pill.offsetWidth,
    h0 = pill.offsetHeight;
  change();
  const w1 = pill.offsetWidth,
    h1 = pill.offsetHeight;
  pill.style.overflow = 'hidden';
  const f = pill.animate(
    [
      { width: w0 + 'px', height: h0 + 'px' },
      { width: w1 + 'px', height: h1 + 'px' },
    ],
    timing
  );
  f.onfinish = f.oncancel = () => {
    pill.style.overflow = '';
  };
}
// where the colour choice is: in the one row, risen above it, or not there at all (a small molecule has no chains or
// secondary structure to colour by)
function placeScheme(show, up) {
  if (up) {
    schemeRow.append(schemePick.box);
    schemeSep.hidden = true;
  } else {
    schemeSep.after(schemePick.box);
    schemeSep.hidden = !show;
  }
  schemePick.box.hidden = !show;
  schemeRow.hidden = !up;
}
// the one row's width, wherever the colour choice is now: its parts, their gaps, the dock's padding and edge
const outer = (e) => {
  const cs = getComputedStyle(e);
  return e.offsetWidth + (parseFloat(cs.marginLeft) || 0) + (parseFloat(cs.marginRight) || 0);
};
const oneRow = () =>
  [repPick.box, measureSep, schemePick.box, measureSep, measureBtn].reduce((w, e) => w + outer(e), 0) + 2 * 5 + 14;
function fitScheme() {
  if (!opened || !pill.offsetParent) return;
  const show = !!mol && mol.polymerish,
    up = show && oneRow() > innerWidth - panelW() - 24;
  if (up === !schemeRow.hidden && show === !schemePick.box.hidden) return;
  dockGrow(() => placeScheme(show, up));
  if (show && !reduce)
    schemePick.box.animate([{ opacity: 0 }, { opacity: 1 }], { ...MOVE, delay: 60, fill: 'backwards' });
  schemePick.place();
  syncPads();
}
let fitting = 0;
const refitScheme = () => {
  if (!fitting)
    fitting = requestAnimationFrame(() => {
      fitting = 0;
      fitScheme();
    });
};
new ResizeObserver(refitScheme).observe(document.documentElement);
[partsSide, infoSide].forEach((p) =>
  new MutationObserver(refitScheme).observe(p, { attributes: true, attributeFilter: ['class'] })
);
if (document.fonts) document.fonts.addEventListener('loadingdone', refitScheme);

// ---------- what is drawn ----------
const draw = () =>
  M.buildScene(mol, {
    rep,
    scheme,
    hidden,
    model: modelAt,
    sel,
    selMode: sel ? selMode : '',
    backboneOnly,
    lineColor: lineColor(),
  });
// a new drawing replaces the old one, and the camera stays where the person left it
function redraw(fade) {
  if (!mol) return;
  if (fade) {
    picked = null;
    viewer.crossfade(() => viewer.swap(draw()));
  } else viewer.swap(draw());
  syncSel();
  if (picked) placePicked();
}
function setModelAt(i) {
  if (!mol || i === modelAt) return;
  modelAt = i;
  syncModelNum();
  points = [];
  redraw(false);
  fillInfo();
}
const syncModelNum = () => {
  if (!mol) return;
  modelSlider.style.setProperty('--p', (mol.models.length > 1 ? (modelAt / (mol.models.length - 1)) * 100 : 0) + '%');
  modelNum.textContent = T('模型 {i} / {n}', { i: modelAt + 1, n: mol.models.length });
};
const posOf = (i) => {
  const P = mol.models[modelAt];
  return new THREE.Vector3(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]);
};

// ---------- the overlay: lines are drawn in the page, so they stay thin at any size ----------
const svgEl = (n, a) => {
  const e = document.createElementNS('http://www.w3.org/2000/svg', n);
  for (const k in a) e.setAttribute(k, a[k]);
  return e;
};
const labels = new Map();
function label(key, x, y, text, hot) {
  let e = labels.get(key);
  if (!e) {
    e = el('span', 'm-label');
    e.dataset.k = key;
    labels.set(key, e);
    over.appendChild(e);
    if (!reduce) e.animate([{ opacity: 0 }, { opacity: 1 }], MOVE);
  }
  if (e.textContent !== text) e.textContent = text;
  e.classList.toggle('hot', !!hot);
  e.style.transform = `translate(calc(${x}px - 50%), calc(${y}px - 50%))`;
  e._seen = true;
}
function drawOverlay() {
  overSvg.textContent = '';
  labels.forEach((e) => {
    e._seen = false;
  });
  if (opened && measuring) {
    // one chain of up to four atoms: two give a distance, three the angle at the middle one, four the dihedral
    const chain =
        hoverPt && points.length && points.length < 4 && hoverPt.atom !== points[points.length - 1].atom
          ? [...points, hoverPt]
          : points,
      live = chain !== points,
      S = chain.map((t) => viewer.project(t.p)),
      n = chain.length;
    for (let k = 1; k < n; k++) {
      const A = S[k - 1],
        B = S[k],
        hot = k === n - 1;
      overSvg.appendChild(
        svgEl('line', { x1: A[0], y1: A[1], x2: B[0], y2: B[1], class: 'm-dist' + (live && hot ? ' live' : '') })
      );
      const text =
        n === 4 && k === 2
          ? T('二面角') + ' ' + deg(dihedral(...chain.map((t) => t.p)))
          : ang(chain[k - 1].p.distanceTo(chain[k].p));
      label('d' + k, (A[0] + B[0]) / 2, (A[1] + B[1]) / 2, text, n === 2 || (n === 4 && k === 2));
    }
    if (n === 3) {
      const V = S[1],
        a = chain[1].p.clone().sub(chain[0].p).angleTo(chain[1].p.clone().sub(chain[2].p));
      label('a', V[0], V[1] - 26, deg((a * 180) / Math.PI), true);
    }
    S.forEach((P, k) =>
      overSvg.appendChild(
        svgEl('circle', { cx: P[0], cy: P[1], r: 4, class: 'm-pt' + (live && k === n - 1 ? ' live' : '') })
      )
    );
    if (hoverPt && !live) {
      const H = viewer.project(hoverPt.p);
      overSvg.appendChild(svgEl('circle', { cx: H[0], cy: H[1], r: 4, class: 'm-pt live' }));
    }
  }
  if (opened && picked && !measuring) {
    const A = viewer.project(picked.p);
    overSvg.appendChild(svgEl('circle', { cx: A[0], cy: A[1], r: 4, class: 'm-pt' }));
    label('pick', A[0], A[1] - 22, picked.text);
  }
  labels.forEach((e, k) => {
    if (!e._seen) {
      e.remove();
      labels.delete(k);
    }
  });
}

// ---------- what is under the pointer: an atom, or a residue on a ribbon ----------
const atomName = (i) => {
  const a = mol.atoms[i];
  return mol.polymerish ? `${a.resName} ${a.resSeq}${a.iCode} · ${a.name}` : a.name;
};
const traceOf = (r) => r.atoms.find((i) => mol.atoms[i].name === 'CA' || mol.atoms[i].name === 'P');
function thingAt(x, y) {
  const h = viewer.hit(x, y);
  if (!h) return null;
  const o = h.object;
  if (o.userData.kind === 'atoms' && h.instanceId != null) {
    const i = o.userData.atoms[h.instanceId];
    return { atom: i, p: posOf(i), text: atomName(i) };
  }
  if (o.userData.kind === 'surface' && h.face) {
    const i = o.userData.atomOf[h.face.a];
    return i >= 0 ? { atom: i, p: posOf(i), text: atomName(i) } : null;
  }
  if (o.userData.kind === 'ribbon' && h.face) {
    const r = o.userData.res[h.face.a];
    if (!r) return null;
    const ca = traceOf(r);
    return {
      atom: ca,
      p: ca != null ? posOf(ca) : h.point.clone(),
      text: T('链 {id}', { id: r.chain }) + ` · ${r.resName} ${r.resSeq}`,
    };
  }
  return null;
}

// ---------- measuring: from atom centre to atom centre ----------
let measuring = false,
  points = [],
  hoverPt = null,
  picked = null;
function setMeasure(on) {
  measuring = on;
  points = [];
  hoverPt = null;
  measureBtn.setAttribute('aria-pressed', String(on));
  root.classList.toggle('measuring', on);
  if (viewer) viewer.dirty = true;
}
const placePicked = () => {
  if (picked && picked.atom != null) picked.p = posOf(picked.atom);
  viewer.dirty = true;
};

// ---------- pointer: a click is a press that didn't travel ----------
let press = null,
  hoverRaf = 0;
function listen(canvas) {
  canvas.addEventListener('pointerdown', (e) => {
    press = { x: e.clientX, y: e.clientY, button: e.button };
    shell.closePop();
  });
  canvas.addEventListener('pointerup', (e) => {
    if (!press || press.button || Math.hypot(e.clientX - press.x, e.clientY - press.y) > 4) {
      press = null;
      return;
    }
    press = null;
    const t = thingAt(e.clientX, e.clientY);
    if (measuring) {
      if (!t || (points.length && points.length < 4 && t.atom != null && points[points.length - 1].atom === t.atom))
        return;
      sound();
      points = points.length < 4 ? [...points, t] : [t];
      viewer.dirty = true;
      return;
    }
    if (e.shiftKey && t && t.atom != null && mol.polymerish) {
      sound();
      addResidues([t.atom]);
      return;
    }
    picked = t;
    viewer.dirty = true;
    if (partsSide.classList.contains('on')) selectGroup(t && t.atom != null ? groupOfAtom(t.atom) : null);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!measuring || press) return;
    cancelAnimationFrame(hoverRaf);
    hoverRaf = requestAnimationFrame(() => {
      hoverPt = thingAt(e.clientX, e.clientY);
      viewer.dirty = true;
    });
  });
  canvas.addEventListener('pointerleave', () => {
    if (hoverPt) {
      hoverPt = null;
      viewer.dirty = true;
    }
  });
  canvas.addEventListener('dblclick', (e) => {
    if (measuring) return;
    const t = thingAt(e.clientX, e.clientY),
      g = t && t.atom != null ? groupOfAtom(t.atom) : null;
    if (g) viewer.setView('iso', false, boxOf(g));
    else {
      sound();
      viewer.setView('iso');
    }
  });
}

// ---------- the structure panel: its groups. Hiding only changes what you see ----------
let selected = null,
  hoverBox = null,
  selBox = null;
const groupOfAtom = (i) => mol.groups.find((g) => g.kind !== 'hydrogen' && g.atoms.includes(i)) || null;
function boxOf(g) {
  const b = new THREE.Box3(),
    v = new THREE.Vector3(),
    P = mol.models[modelAt];
  for (const i of g.atoms) b.expandByPoint(v.set(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]));
  return b.expandByScalar(1.2);
}
function groupTitle(g) {
  const times = g.count > 1 ? ' × ' + g.count : '';
  if (g.kind === 'chain') return T('链 {id} · {n} 个残基', { id: g.id || '–', n: grouped(g.count) });
  if (g.kind === 'ligand') return T('配体 {id}', { id: g.id }) + times;
  if (g.kind === 'ion') return T('离子 {id}', { id: g.id }) + times;
  if (g.kind === 'water') return T('水分子 · {n}', { n: grouped(g.count) });
  return T('氢原子 · {n}', { n: grouped(g.count) });
}
function frameHelper(h, g) {
  if (!h) return;
  if (!g) {
    h.visible = false;
    viewer.dirty = true;
    return;
  }
  h.box.copy(boxOf(g));
  h.visible = true;
  h.updateMatrixWorld(true);
  viewer.dirty = true;
}
function selectGroup(g) {
  selected = g;
  frameHelper(selBox, g);
  if (selBox) selBox.material.color.copy(viewer.ink);
  if (partsSide.classList.contains('on')) syncParts();
  const row = g && partsSide.querySelector(`[data-key="${CSS.escape(g.key)}"]`);
  if (row) row.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
}
function toggleHide(g) {
  if (hidden.has(g.key)) hidden.delete(g.key);
  else hidden.add(g.key);
  redraw(true);
  syncParts();
}
// what the file hides at first (water, hydrogens) isn't something the person did, so Show All leaves it hidden
function showAll() {
  hidden = new Set([...hidden].filter((k) => startHidden.has(k)));
  redraw(true);
  syncParts();
}

// ---------- biological assemblies: the file holds one asymmetric unit; the molecule as it works may be several ----------
const OLIG = [
  '',
  '单体',
  '二聚体',
  '三聚体',
  '四聚体',
  '五聚体',
  '六聚体',
  '七聚体',
  '八聚体',
  '九聚体',
  '十聚体',
  '十一聚体',
  '十二聚体',
];
const OLIG_WORD = [
  '',
  'monomeric',
  'dimeric',
  'trimeric',
  'tetrameric',
  'pentameric',
  'hexameric',
  'heptameric',
  'octameric',
  'nonameric',
  'decameric',
  'undecameric',
  'dodecameric',
];
function asmName(k) {
  if (k < 0) return T('不对称单元');
  const A = base.assemblies[k],
    n = A.count || Math.max(0, OLIG_WORD.indexOf(A.olig));
  return n ? (OLIG[n] ? T(OLIG[n]) : T('{n} 聚体', { n })) : T('组装体 {id}', { id: A.id });
}
// the choices: the file as it is, and up to four assemblies that differ from it; two of the same kind are told apart
// by number
function asmChoices() {
  const out = ((base && base.assemblies) || [])
    .map((A, k) => (A.same ? -1 : k))
    .filter((k) => k >= 0)
    .slice(0, 4);
  if (!out.length) return [];
  const names = out.map(asmName),
    dup = (t) => names.filter((x) => x === t).length > 1;
  return [
    [-1, asmName(-1)],
    ...out.map((k, j) => [k, dup(names[j]) ? T('组装体 {id}', { id: base.assemblies[k].id }) : names[j]]),
  ];
}
function setAsm(k) {
  if (k === asmAt) return;
  const next = k < 0 ? base : M.assemble(base, k);
  if (!next) return;
  asmAt = k;
  siteAt.clear();
  selectGroup(null);
  picked = null;
  points = [];
  sel = null;
  selMode = '';
  selChain = '';
  made = null;
  viewer.crossfade(() => {
    mol = next;
    hidden = new Set(startHidden);
    modelAt = Math.min(modelAt, mol.models.length - 1);
    viewer.swap(draw());
    viewer.setView('iso', true);
  });
  syncModelRow();
  refill();
}
function asmSection(body) {
  const list = asmChoices();
  if (!list.length) return;
  const box = el('div', 'm-sel m-top'),
    ch = el('div', 'chips');
  list.forEach(([k, t]) => {
    const b = el('button', 'chip dyn', t);
    b.type = 'button';
    b.id = 'asm-' + (k < 0 ? 'file' : base.assemblies[k].id);
    b.setAttribute('aria-pressed', String(k === asmAt));
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', () => {
      sound();
      setAsm(k);
    });
    ch.appendChild(b);
  });
  box.append(el('span', 'side-label dyn', T('生物组装体')), ch);
  body.appendChild(box);
}
const cssAccent = () => getComputedStyle(root).getPropertyValue('--accent').trim() || '#FF6A00';
let partsFold = null,
  partsPill = null;
function buildParts(body) {
  asmSection(body);
  const list = el('div', 'part-list');
  list.id = 'partList';
  partsPill = el('i', 'list-pl');
  list.appendChild(partsPill);
  const all = el('button', 'btn soft side-wide', T('显示全部'));
  all.type = 'button';
  all.id = 'partsAll';
  all.addEventListener('mousedown', (e) => e.preventDefault());
  all.addEventListener('click', () => {
    sound();
    showAll();
  });
  const f = el('div', 'm-fold'),
    fi = el('div', 'm-in');
  fi.appendChild(all);
  f.appendChild(fi);
  f.hidden = true;
  partsFold = f;
  for (const g of mol.groups) {
    const row = el('button', 'part-row');
    row.type = 'button';
    row.dataset.key = g.key;
    row.append(el('span', 'part-n', groupTitle(g)));
    const act = (ic, tip, run, cls) => {
      const b = el('i', 'part-a ' + (cls || ''));
      b.innerHTML = icon(ic);
      b.dataset.tip = T(tip);
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        sound();
        run();
      });
      return b;
    };
    // what binds to a chain is seen where it binds; anything else is simply brought into view
    const site = (g.kind === 'ligand' || g.kind === 'ion') && mol.polymerish;
    row.append(
      site
        ? act('focus', '查看结合位点', () => showSite(g))
        : act('focus', '聚焦', () => viewer.setView('iso', false, boxOf(g))),
      act('eye', '隐藏', () => toggleHide(g), 'part-eye')
    );
    row.addEventListener('mousedown', (e) => e.preventDefault());
    row.addEventListener('click', () => {
      sound();
      selectGroup(selected === g ? null : g);
    });
    row.addEventListener('dblclick', () => viewer.setView('iso', false, boxOf(g)));
    row.addEventListener('pointerenter', () => {
      hoverBox.material.color.set(cssAccent());
      frameHelper(hoverBox, g);
    });
    row.addEventListener('pointerleave', () => frameHelper(hoverBox, null));
    row._g = g;
    list.appendChild(row);
  }
  body.append(list, f);
  const extra = el('div', 'm-extra');
  if (mol.polymerish)
    extra.append(
      toggleRow({
        id: 'backboneRow',
        label: '仅显示主链',
        get: () => backboneOnly,
        toggle: () => {
          backboneOnly = !backboneOnly;
          redraw(true);
        },
      })
    );
  extra.append(
    toggleRow({
      id: 'fogRow',
      label: '深度渐隐',
      get: () => fogOn,
      toggle: () =>
        viewer.crossfade(() => {
          fogOn = !fogOn;
          viewer.dirty = true;
        }),
    })
  );
  body.append(extra);
  if (mol.polymerish) {
    const part = el('div', 'm-extra');
    part.appendChild(selSection());
    body.append(part);
  }
}
// the selected row of a list: the dark block slides between the rows
const placeListPill = (pl, row) => {
  if (!row) {
    pl.style.opacity = 0;
    return;
  }
  if (!row.offsetParent) return;
  const fresh = pl.style.opacity !== '1';
  if (fresh) pl.style.transition = 'opacity var(--t-1) var(--e-out)';
  pl.style.opacity = '1';
  pl.style.transform = `translateY(${row.offsetTop}px)`;
  pl.style.height = row.offsetHeight + 'px';
  if (fresh) {
    void pl.offsetWidth;
    pl.style.transition = '';
  }
};
function syncParts() {
  partsSide.querySelectorAll('.part-row').forEach((r) => {
    const v = !hidden.has(r._g.key),
      eye = r.querySelector('.part-eye');
    r.classList.toggle('off', !v);
    r.setAttribute('aria-pressed', String(r._g === selected));
    const want = v ? 'eye' : 'hidden';
    if (eye.dataset.ic !== want) {
      eye.innerHTML = icon(want);
      eye.dataset.ic = want;
      eye.dataset.tip = T(v ? '隐藏' : '显示');
    }
  });
  if (partsPill && partsPill.isConnected)
    placeListPill(partsPill, partsSide.querySelector('.part-row[aria-pressed="true"]'));
  foldTo(
    partsFold,
    [...hidden].some((k) => !startHidden.has(k))
  );
}
// a row that is only there when it means something opens and closes in place
function foldTo(f, show) {
  if (!f || f.hidden !== show) return;
  f.getAnimations().forEach((a) => a.cancel());
  if (reduce) {
    f.hidden = !show;
    return;
  }
  if (show) f.hidden = false;
  const h = f.offsetHeight;
  f.style.overflow = 'hidden';
  const a = f.animate(
    show
      ? [
          { height: 0, opacity: 0 },
          { height: h + 'px', opacity: 1 },
        ]
      : [
          { height: h + 'px', opacity: 1 },
          { height: 0, opacity: 0 },
        ],
    MOVE
  );
  a.onfinish = () => {
    if (!show) f.hidden = true;
    f.style.overflow = '';
  };
  a.oncancel = () => {
    f.style.overflow = '';
  };
}

// ---------- selecting residues: by chain and number, by distance around what is chosen, or by Shift-clicking ----------
let selChain = '',
  selStatus = null,
  selModes = null,
  selClear = null,
  selFold = null;
const resKey = (a) => a.chain + '|' + a.resSeq + '|' + a.iCode;
function setSel(next) {
  sel = next && next.size ? next : null;
  if (!sel) selMode = '';
  redraw(true);
}
// a selection is always whole residues: half a side chain means nothing
function addResidues(list, keep = true) {
  const keys = new Set(list.map((i) => resKey(mol.atoms[i]))),
    next = new Set(keep && sel ? sel : []);
  mol.atoms.forEach((a, i) => {
    if (keys.has(resKey(a))) next.add(i);
  });
  setSel(next);
}
function selectRange(from, to) {
  if (!isFinite(from) || !isFinite(to)) return;
  if (from > to) [from, to] = [to, from];
  const out = [];
  mol.atoms.forEach((a, i) => {
    if (!a.water && (!selChain || a.chain === selChain) && a.resSeq >= from && a.resSeq <= to) out.push(i);
  });
  addResidues(out, false);
}
// everything within d of the selection joins it, water included
function grow(d) {
  if (!sel || !(d > 0)) return;
  addResidues(near(sel, Math.min(d, 20)), true);
}
// the atoms within d of any in `from`; a grid of d-sized cells keeps it quick on big structures
function near(from, d) {
  const P = mol.models[modelAt],
    cell = Math.max(d, 1),
    grid = new Map(),
    k3 = (x, y, z) => x + ',' + y + ',' + z,
    out = [];
  for (const i of from) {
    const g = k3(Math.floor(P[i * 3] / cell), Math.floor(P[i * 3 + 1] / cell), Math.floor(P[i * 3 + 2] / cell));
    let l = grid.get(g);
    if (!l) grid.set(g, (l = []));
    l.push(i);
  }
  for (let i = 0; i < mol.atoms.length; i++) {
    if (from.has(i)) continue;
    const x = P[i * 3],
      y = P[i * 3 + 1],
      z = P[i * 3 + 2],
      gx = Math.floor(x / cell),
      gy = Math.floor(y / cell),
      gz = Math.floor(z / cell);
    let hit = false;
    for (let a = -1; a <= 1 && !hit; a++)
      for (let b = -1; b <= 1 && !hit; b++)
        for (let c = -1; c <= 1 && !hit; c++) {
          const l = grid.get(k3(gx + a, gy + b, gz + c));
          if (l)
            for (const j of l) {
              const dx = P[j * 3] - x,
                dy = P[j * 3 + 1] - y,
                dz = P[j * 3 + 2] - z;
              if (dx * dx + dy * dy + dz * dz <= d * d) {
                hit = true;
                break;
              }
            }
        }
    if (hit) out.push(i);
  }
  return out;
}
// a ligand's binding site: the ligand and every residue within 5 Å of it, its hydrogen bonds drawn, the camera on it.
// A ligand that appears more than once is visited one copy at a time: each click moves on to the next
const siteAt = new Map();
function showSite(g) {
  const copies = [...new Set(g.atoms.map((i) => resKey(mol.atoms[i])))],
    k = ((siteAt.get(g.key) ?? -1) + 1) % copies.length;
  siteAt.set(g.key, k);
  const lig = new Set(g.atoms.filter((i) => resKey(mol.atoms[i]) === copies[k])),
    keys = new Set(
      near(lig, 5)
        .filter((i) => !mol.atoms[i].water)
        .map((i) => resKey(mol.atoms[i]))
    ),
    next = new Set(lig);
  mol.atoms.forEach((a, i) => {
    if (keys.has(resKey(a))) next.add(i);
  });
  selMode = '';
  setSel(next);
  const b = new THREE.Box3(),
    v = new THREE.Vector3(),
    P = mol.models[modelAt];
  for (const i of next) b.expandByPoint(v.set(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]));
  viewer.setView('iso', false, b.expandByScalar(1));
}
function syncSel() {
  if (!selStatus || !selStatus.isConnected) return;
  if (sel) {
    const res = new Set([...sel].map((i) => resKey(mol.atoms[i]))).size,
      hb = viewer.root && viewer.root.userData.hb;
    selStatus.textContent =
      T('已选 {n} 个残基', { n: grouped(res) }) + (hb ? ' · ' + T('{n} 条氢键', { n: grouped(hb) }) : '');
  } else selStatus.textContent = T('Shift + 点击原子，可逐个添加所属残基。');
  [...selModes.children].forEach((b) => {
    b.disabled = !sel;
    b.setAttribute('aria-pressed', String(!!sel && b.dataset.k === selMode));
  });
  selClear.hidden = !sel;
  foldTo(selFold, !!sel);
}
const measureText = document.createElement('canvas').getContext('2d');
function selSection() {
  const box = el('div', 'm-sel'),
    head = el('div');
  head.appendChild(el('span', 'side-label dyn', T('选择')));
  const chains = mol.groups.filter((g) => g.kind === 'chain').map((g) => g.id);
  const chip = (t, on, run) => {
    const b = el('button', 'chip dyn', t);
    b.type = 'button';
    b.setAttribute('aria-pressed', String(on));
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', () => {
      sound();
      run(b);
    });
    return b;
  };
  if (chains.length > 1) {
    const ch = el('div', 'chips');
    ch.id = 'selChains';
    [['', T('全部')], ...chains.map((c) => [c, T('链 {id}', { id: c })])].forEach(([k, t]) => {
      const b = chip(t, k === selChain, (b) => {
        selChain = k;
        [...ch.children].forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      });
      b.dataset.v = k;
      ch.appendChild(b);
    });
    head.appendChild(ch);
  }
  // DotAny Image's number field (its Save As card's pixel size): a short centred number over the family's underline.
  // The typing effect draws text from the left, so the field hugs its digits and sits in the middle, the way the Save
  // As card's name field hugs the name
  const field = (id, v, aria) => {
    const wrap = el('label', 'sv-num m-num'),
      inner = el('span', 'fi'),
      i = document.createElement('input');
    i.type = 'text';
    i.inputMode = 'decimal';
    i.id = id;
    i.value = v;
    i.spellcheck = false;
    i.autocomplete = 'off';
    i.setAttribute('aria-label', aria);
    inner.appendChild(i);
    wrap.appendChild(inner);
    const fit = () => {
      const cs = getComputedStyle(i);
      measureText.font = cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
      inner.style.width = Math.ceil(measureText.measureText(i.value).width) + 3 + 'px';
    };
    i.addEventListener('input', fit);
    requestAnimationFrame(() => {
      fit();
      inkfall(i);
    });
    return [wrap, i];
  };
  const seqs = mol.atoms.filter((a) => a.polymer).map((a) => a.resSeq),
    lo = seqs.reduce((a, b) => Math.min(a, b), Infinity),
    hi = seqs.reduce((a, b) => Math.max(a, b), -Infinity);
  const [fA, iA] = field('selFrom', String(lo), T('起始残基')),
    [fB, iB] = field('selTo', String(hi), T('结束残基')),
    goRange = el('button', 'btn soft', T('选中残基'));
  goRange.type = 'button';
  goRange.id = 'selRange';
  const runRange = () => {
    sound();
    selectRange(parseInt(iA.value, 10), parseInt(iB.value, 10));
  };
  goRange.addEventListener('click', runRange);
  [iA, iB].forEach((i) =>
    i.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        runRange();
      }
    })
  );
  // the two ways in share one grid: a name on the left, the numbers in columns on the right, the buttons in a row below
  const name = (t) => el('span', 'side-label dyn', T(t)),
    form = el('div', 'm-form');
  form.append(name('残基'), fA, el('span', 'sv-x dyn', T('到')), fB);
  const [fD, iD] = field('selDist', '5', T('距离')),
    goGrow = el('button', 'btn soft', T('按距离扩展'));
  goGrow.type = 'button';
  goGrow.id = 'selGrow';
  const runGrow = () => {
    sound();
    grow(parseFloat(iD.value));
  };
  goGrow.addEventListener('click', runGrow);
  iD.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      runGrow();
    }
  });
  form.append(name('距离'), fD, el('span', 'sv-x', 'Å'), el('span'));
  const go = el('div', 'side-row');
  go.append(goRange, goGrow);
  const ways = el('div', 'm-act m-ways');
  ways.append(form, go);
  selStatus = el('p', 'side-note dyn');
  selStatus.id = 'selStatus';
  // clearing is the status line's own small action, the way a list row carries its eye
  selClear = el('button', 'part-a');
  selClear.type = 'button';
  selClear.id = 'selClear';
  selClear.innerHTML = icon('close');
  selClear.dataset.tip = T('清除选择');
  selClear.setAttribute('aria-label', T('清除选择'));
  selClear.addEventListener('mousedown', (e) => e.preventDefault());
  selClear.addEventListener('click', () => {
    sound();
    setSel(null);
  });
  const st = el('div', 'm-st');
  st.append(selStatus, selClear);
  selModes = el('div', 'chips');
  [
    ['', '标出'],
    ['only', '只看选中'],
    ['hide', '隐藏选中'],
  ].forEach(([k, t]) => {
    const b = chip(T(t), false, () => {
      if (!sel || selMode === k) return;
      selMode = k;
      redraw(true);
    });
    b.dataset.k = k;
    b.id = 'selMode-' + (k || 'mark');
    selModes.appendChild(b);
  });
  selFold = el('div', 'm-fold');
  const fi = el('div', 'm-in');
  fi.appendChild(selModes);
  selFold.appendChild(fi);
  selFold.hidden = !sel;
  selClear.hidden = !sel;
  const act = el('div');
  act.append(st, selFold);
  // the label sits on what follows it, as in DotAny Image's panels: the chain chips, or the fields when there is one chain
  if (head.childNodes.length > 1) box.append(head, ways, act);
  else {
    head.appendChild(ways);
    box.append(head, act);
  }
  requestAnimationFrame(syncSel);
  return box;
}

// ---------- the facts ----------
function panelInfo(body) {
  const dl = el('dl', 'info-list'),
    row = (k, v) => {
      if (v == null || v === '') return;
      const d = el('div');
      d.append(el('dt', 'dyn', T(k)), el('dd', 'dyn', v));
      dl.appendChild(d);
    };
  const chains = mol.groups.filter((g) => g.kind === 'chain').length;
  row('格式', mol.format);
  row('标题', mol.title);
  if (asmChoices().length) row('当前显示', asmName(asmAt));
  row('实验方法', mol.method ? T(mol.method) : '');
  if (mol.resolution) row('分辨率', ang(mol.resolution));
  row('原子数', grouped(mol.atoms.length));
  if (mol.polymerish) {
    row('残基数', grouped(M.residuesOf(mol)));
    row('链数', grouped(chains));
    const c = M.ssCounts(M.backbone(mol, mol.models[modelAt]));
    row('二级结构', T('{h} 段螺旋 · {e} 段折叠', { h: c.h, e: c.e }));
  }
  const lig = mol.groups.filter((g) => g.kind === 'ligand' || g.kind === 'ion').map((g) => g.id);
  if (lig.length) row('配体', lig.join(T('、')));
  const w = mol.groups.find((g) => g.kind === 'water');
  if (w) row('水分子', grouped(w.count));
  if (mol.models.length > 1) row(mol.kind === 'sdf' ? '记录数' : '模型数', grouped(mol.models.length));
  {
    const P = mol.models[modelAt],
      lo = [Infinity, Infinity, Infinity],
      hi = [-Infinity, -Infinity, -Infinity];
    mol.atoms.forEach((a, i) => {
      if (a.water) return;
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k], P[i * 3 + k]);
        hi[k] = Math.max(hi[k], P[i * 3 + k]);
      }
    });
    if (hi[0] >= lo[0]) row('边界尺寸', hi.map((v, k) => num(+(v - lo[k]).toFixed(1))).join(' × ') + ' Å');
  }
  if (mol.cell) {
    const c = mol.cell,
      d = (v) => num(+v.toFixed(2));
    row('晶胞', `${d(c.a)} × ${d(c.b)} × ${d(c.c)} Å`);
    row('晶胞角', `${d(c.al)}° · ${d(c.be)}° · ${d(c.ga)}°`);
    row('空间群', c.group);
  }
  if (!mol.polymerish) {
    const f = M.formulaOf(mol);
    row('分子式', f.text);
    row('分子量', num(+f.weight.toFixed(2)) + ' g/mol');
  }
  row('文件大小', money(fileSize));
  body.appendChild(dl);
}
function fill(side, kind) {
  side.textContent = '';
  const body = el('div', 'side-body');
  side.append(el('h3', 'dyn', T(kind === 'parts' ? '结构' : '信息')), body);
  if (kind === 'parts') {
    buildParts(body);
    syncParts();
  } else panelInfo(body);
}
function fillInfo() {
  if (!opened || !infoSide.classList.contains('on')) return;
  const y = infoSide.scrollTop;
  fill(infoSide, 'info');
  infoSide.scrollTop = y;
}
// what is drawn in a panel follows the structure shown (an assembly, the language)
function refill() {
  if (opened && partsSide.classList.contains('on')) {
    const y = partsSide.scrollTop;
    fill(partsSide, 'parts');
    partsSide.scrollTop = y;
  }
  fillInfo();
}
// the shell opens and closes the panels; the stage makes room, and a panel is drawn as it opens
for (const [side, kind] of [
  [partsSide, 'parts'],
  [infoSide, 'info'],
]) {
  let was = false;
  new MutationObserver(() => {
    const on = side.classList.contains('on');
    if (on === was) return;
    was = on;
    if (on && opened) fill(side, kind);
    if (!on && kind === 'parts' && viewer) {
      selectGroup(null);
      frameHelper(hoverBox, null);
    }
    shell.closePop();
    syncPads();
  }).observe(side, { attributes: true, attributeFilter: ['class'] });
}

// ---------- opening ----------
// read, then shown: the shell asks the program for the file, and the page reads it. Only a structure that read whole
// becomes the open file
async function openMolecule(path) {
  const seq = ++openSeq,
    name = baseName(path);
  let buf;
  try {
    buf = await own.readMolecule(path);
  } catch (e) {
    return { status: ['missing', 'refused'].includes(String(e)) ? String(e) : 'damaged' };
  }
  let m;
  try {
    await stageReady();
    m = M.readMolecule(new Uint8Array(buf), name);
  } catch (e) {
    if (!M) {
      console.error(e);
      return { status: 'damaged' };
    }
    if (e instanceof M.NotMolecule && e.message === 'smallcif') return { status: 'smallcif' };
    return { status: 'damaged' };
  }
  if (seq !== openSeq) return { status: 'abandoned' };
  const r = await own.adoptMolecule(path);
  return { ...r, _m: m };
}
function syncModelRow() {
  modelRow.hidden = !mol || mol.models.length < 2;
  if (!mol) return;
  modelSlider.max = mol.models.length;
  modelSlider.value = modelAt + 1;
  syncModelNum();
  syncPads();
}
function hold(m, size) {
  if (viewer) selectGroup(null);
  setMeasure(false);
  shell.closePop();
  picked = null;
  // the first assembly is how the molecule exists, so it is what opens, when it differs from the file
  base = m;
  asmAt = -1;
  siteAt.clear();
  if (m.assemblies && m.assemblies[0] && !m.assemblies[0].same) {
    const a = M.assemble(m, 0);
    if (a) {
      m = a;
      asmAt = 0;
    }
  }
  mol = m;
  fileSize = size;
  src = { kind: KIND[base.kind] || '', bytes: base.source, asm: -1, model: null };
  made = null;
  opened = true;
  edits = savedAt = 0;
  // what the common viewers show first: chains as ribbons with what binds to them as balls and sticks, the water and
  // the hydrogens put away; a small molecule whole, as balls and sticks
  rep = m.polymerish ? 'cartoon' : 'ball';
  scheme = m.polymerish ? 'ss' : 'element';
  modelAt = 0;
  hidden = new Set(m.polymerish ? ['water', 'h'] : []);
  startHidden = new Set(hidden);
  sel = null;
  selMode = '';
  selChain = '';
  backboneOnly = false;
  repPick.btns.find((b) => b.dataset.k === 'cartoon').disabled = !m.polymerish;
  schemePick.btns.find((b) => b.dataset.k === 'bfactor').disabled = !M.bRange(m);
  placeScheme(m.polymerish, false);
  syncModelRow();
  syncPads();
  viewer.setModel(draw());
  partsBtn.hidden = !m.groups.length;
  repPick.set(rep);
  schemePick.set(scheme);
  refitScheme();
  if (!reduce) viewer.renderer.domElement.animate([{ opacity: 0 }, { opacity: 1 }], GROW);
}
function goEmpty() {
  setMeasure(false);
  shell.closePop();
  opened = false;
  picked = null;
  if (viewer) viewer.clear();
  base = mol = null;
  src = null;
  made = null;
  modelRow.hidden = schemeRow.hidden = true;
  syncPads();
}

function keys(e) {
  const mod = e.ctrlKey || e.metaKey || e.altKey,
    k = e.key,
    a = document.activeElement,
    typing = /INPUT|TEXTAREA/.test(a.tagName) && a.type !== 'range';
  if (!opened || typing || mod) return;
  if (k === 'Escape') {
    if (measuring) {
      sound();
      setMeasure(false);
      return;
    }
    if (picked) {
      picked = null;
      viewer.dirty = true;
    }
    return;
  }
  if (document.querySelector('.dlg.on, .set.on, .ask-wrap.on')) return;
  if (k === 'm' || k === 'M') {
    sound();
    setMeasure(!measuring);
  }
}

// ---------- saving: the family's card; what goes to disk is made here ----------
let sharpKey = '2160',
  transparentOn = true,
  made = null,
  written = null;
const sdfFits = () => !!mol && mol.atoms.length <= 999 && (mol.bonds ? mol.bonds.length / 2 : 0) <= 999;
// the file's own bytes, when it is shown as the file holds it (not as an assembly) and saved in its own format; bytes
// this program wrote hold one model, so they are the file only while that model is shown
const sameFile = (fmt) =>
  !!src && !!src.bytes && src.kind === fmt && src.asm === asmAt && (src.model == null || src.model === modelAt);
async function bytesFor(fmt) {
  if (sameFile(fmt)) return src.bytes;
  if (fmt === 'png') {
    const { blob } = await viewer.snapshot(+sharpKey, transparentOn);
    return new Uint8Array(await blob.arrayBuffer());
  }
  const key = [fmt, asmAt, modelAt].join('|');
  if (made && made.key === key) return made.bytes;
  const write = { pdb: M.writePdb, cif: M.writeCif, sdf: M.writeSdf, xyz: M.writeXyz }[fmt];
  const bytes = write(mol, modelAt);
  made = { key, bytes };
  return bytes;
}
// the new file's size: exact for the structure formats, from the bytes themselves; a fair guess for a picture
async function estimate(fmt) {
  if (!mol) return null;
  if (fmt === 'png') {
    const w = (+sharpKey * stage.clientWidth) / Math.max(1, stage.clientHeight);
    return Math.round(w * +sharpKey * (transparentOn ? 0.18 : 0.3));
  }
  return (await bytesFor(fmt)).length;
}
function saveRows(box, fmt, again) {
  if (fmt !== 'png') return;
  const wrap = el('div'),
    c = chips({
      id: 'sharpChips',
      options: [
        ['1080', '1080'],
        ['2160', '2160'],
        ['4320', '4320'],
      ],
      get: () => sharpKey,
      pick: (v) => {
        sharpKey = v;
        again();
      },
    });
  c.querySelectorAll('.chip').forEach((b) => {
    b.id = 'sharp-' + b.dataset.v;
  });
  wrap.append(el('span', 'side-label dyn', T('采样清晰度')), c);
  box.append(
    wrap,
    toggleRow({
      id: 'pngClear',
      label: '透明背景',
      get: () => transparentOn,
      toggle: () => {
        transparentOn = !transparentOn;
        again();
      },
    })
  );
}
async function saveTo(path, fmt) {
  const bytes = await bytesFor(fmt);
  written = { bytes };
  // a picture isn't the structure: the Rust side leaves it off the recent list, and the family keeps the window on the
  // structure
  return own.saveMolecule(path, bytes, fmt === 'png');
}

// ---------- language ----------
shell.onLang(() => {
  refitScheme();
  if (opened) {
    [repPick, schemePick].forEach((g) => g.place());
    syncModelNum();
    picked = null;
    refill();
    viewer.dirty = true;
  }
});
if (document.fonts && document.fonts.ready)
  document.fonts.ready.then(() => {
    [repPick, schemePick].forEach((g) => g.place());
  });

// with DOTANY_TEST set, shell.test exposes the viewer and its actions, so that an automated test can read and drive it
// (defineProperties, not assign: the getters stay live)
Object.defineProperties(
  shell.test,
  Object.getOwnPropertyDescriptors({
    touch() {
      edits++;
      shell.changed();
    },
    get viewer() {
      return viewer;
    },
    get THREE() {
      return THREE;
    },
    stageReady,
    get mol() {
      return mol;
    },
    get base() {
      return base;
    },
    get rep() {
      return rep;
    },
    get scheme() {
      return scheme;
    },
    get asmAt() {
      return asmAt;
    },
    get modelAt() {
      return modelAt;
    },
    get fogOn() {
      return fogOn;
    },
    get sel() {
      return sel;
    },
    get selMode() {
      return selMode;
    },
    get points() {
      return points;
    },
    get picked() {
      return picked;
    },
    get hidden() {
      return [...hidden];
    },
    get made() {
      return made;
    },
    sameFile,
    setMeasure,
    setModelAt,
    setAsm,
    showSite,
    selectGroup,
    toggleHide,
    showAll,
    selectRange,
    grow,
    addResidues,
    setSel,
    thingAt,
    groups: () => (mol ? mol.groups.map((g) => ({ key: g.key, kind: g.kind, id: g.id, count: g.count })) : []),
    atomAt: (i) => (mol ? { ...mol.atoms[i], p: posOf(i).toArray() } : null),
    // where an atom is on the screen, for a click that should land on it
    screenOf: (i) => {
      const [x, y] = viewer.project(posOf(i)),
        r = stage.getBoundingClientRect();
      return [x + r.left, y + r.top];
    },
  })
);
shell.begin();
// once the window is up and quiet, three.js and the readers load in the background and the stage's drawing context and
// light are made ready (viewer.js prepare); a file the program was started with has already asked for them
const warm = () =>
  loadEngine()
    .then((v) => {
      if (!viewer && !prepared) prepared = v.prepare();
    })
    .catch(() => {});
// WebKit (the Mac's WKWebView) has no requestIdleCallback: there the warming waits a moment instead
const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 200));
new MutationObserver((_, mo) => {
  if (root.dataset.ready !== '1') return;
  mo.disconnect();
  idle(() => warm(), { timeout: 2000 });
}).observe(root, { attributes: true, attributeFilter: ['data-ready'] });
