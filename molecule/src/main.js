// DotAny Molecule: a molecular structure on the family's page. The window around it, from the top bar to settings and
// the save card, is shared/web; the stage, the dock, measuring, the structure panel with its selection, and the facts
// are here.
import { createShell } from '@dotany/web/shell.js';
import { el, icon, root, reduce, sound } from '@dotany/web/shared.js';
import { T, num, size as sizeText } from '@dotany/web/i18n.js';
import { chips, toggleRow } from '@dotany/web/parts.js';
import { baseName } from '@dotany/web/paths.js';
import { canOpen as familyCanOpen, printWindow, closeWindow } from '@dotany/web/backend.js';
import { inkfall } from '@dotany/web/inkfall-input.js';
import { LUCIDE } from './icons.js';
import * as own from './backend.js';
import { infoOf, pictureOptions } from './job.js';
import * as SK from './sketch/model.js';
import { createEditor } from './sketch/editor.js';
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

// a small molecule's drawing, its flat and 3D forms, and its masses (src/chem.js) are worked out in a worker
// (src/chem-worker.js), so a 3D shape that takes seconds never stops the window. The worker starts with the first small
// molecule, so a protein never waits for it; each of C's calls asks it and answers with a promise
let chemWorker = null,
  asked = 0;
const asking = new Map();
function chemAsk(fn, args) {
  if (!chemWorker) {
    chemWorker = new Worker(new URL('./chem-worker.js', import.meta.url), { type: 'module' });
    chemWorker.onmessage = ({ data: { id, value, error } }) => {
      const a = asking.get(id);
      if (!a) return;
      asking.delete(id);
      if (error == null) a.resolve(value);
      else a.reject(new Error(error));
    };
    // a worker that couldn't start, or broke, fails what it was asked; the next question starts a new one
    chemWorker.onerror = (e) => {
      e.preventDefault();
      chemWorker.terminate();
      chemWorker = null;
      for (const a of asking.values()) a.reject(new Error('chem: ' + (e.message || 'the worker stopped')));
      asking.clear();
    };
  }
  const id = ++asked;
  return new Promise((resolve, reject) => {
    asking.set(id, { resolve, reject });
    chemWorker.postMessage({ id, fn, args });
  });
}
const C = Object.fromEntries(
  [
    'readDrawing',
    'moleculeOf',
    'drawingParts',
    'flatten',
    'svgForPage',
    'exportDrawing',
    'shape3d',
    'facts',
    'drawingOfKet',
    'editable',
    'writeDrawing',
    'tidy',
    'analysis',
  ].map((fn) => [fn, (...args) => chemAsk(fn, args)])
);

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
  it: () => import('./lang/it.json'),
  pl: () => import('./lang/pl.json'),
  ru: () => import('./lang/ru.json'),
  uk: () => import('./lang/uk.json'),
  tr: () => import('./lang/tr.json'),
  id: () => import('./lang/id.json'),
  vi: () => import('./lang/vi.json'),
};

// the structure formats, by extension, each also gzipped (1abc.cif.gz), as the Protein Data Bank serves them. ChemDraw's
// drawings (CDX, CDXML) are the last two
const STRUCTURES = ['pdb', 'ent', 'pdbqt', 'cif', 'mmcif', 'sdf', 'sd', 'mol', 'mol2', 'xyz', 'cdx', 'cdxml'];
const STRUCTURE_NAME = new RegExp(`.\\.(${STRUCTURES.join('|')})(\\.gz)?$`, 'i');
const DRAWING_NAME = /\.(cdx|cdxml)(\.gz)?$/i;
// the save card's formats. MOL2 and the ChemDraw formats open but aren't written; pictures are copies that aren't the
// structure: of the stage in 3D, of the drawing in 2D (where SVG and PDF are offered too)
const FORMATS = {
  pdb: { ext: '.pdb', label: 'PDB' },
  cif: { ext: '.cif', label: 'CIF' },
  sdf: { ext: '.sdf', label: 'SDF' },
  xyz: { ext: '.xyz', label: 'XYZ' },
  svg: { ext: '.svg', label: 'SVG', export: true },
  pdf: { ext: '.pdf', label: 'PDF', export: true },
  png: { ext: '.png', label: 'PNG', export: true },
  // a drawing's own formats: ChemDraw's, binary and XML, and MDL's molfile
  cdx: { ext: '.cdx', label: 'CDX' },
  cdxml: { ext: '.cdxml', label: 'CDXML' },
  mol: { ext: '.mol', label: 'MOL' },
  // never offered (formatsFor leaves them out): the card knows these two-part extensions, so a file opened as
  // 1abc.cif.gz is offered as 1abc, not 1abc.cif
  ...Object.fromEntries(STRUCTURES.map((x) => ['gz-' + x, { ext: `.${x}.gz`, label: x.toUpperCase() }])),
};
// which saved format is the file's own: PDBQT and ENT are written the way PDB is, MOL the way SDF is
const KIND = { pdb: 'pdb', cif: 'cif', sdf: 'sdf', mol: 'sdf', xyz: 'xyz' };
const QUICK = { duration: 140, easing: 'cubic-bezier(.2,.7,.2,1)' },
  MOVE = { duration: 240, easing: 'cubic-bezier(.2,.7,.2,1)' },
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
// a small molecule can also be seen flat, the way it is drawn. view: '3d' or '2d'. drawing: what the flat view draws
// (null when there is no flat view): { input } for Indigo, { mols } how many molecules, { svg, w, h } once drawn
let view = '3d',
  drawing = null,
  // the view a structure opens in, on its way (setView): a ChemDraw drawing is drawn flat first
  viewing = null;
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
  print: () => printView(),
  fileItems: () => [{ value: 'copyView', label: '复制为图片', run: () => copyView() }],
  licences: [
    ['three.js', '三维渲染引擎', 'MIT'],
    ['fflate', 'GZIP', 'MIT'],
    ['Indigo', '化学结构绘制', 'Apache-2.0'],
    ['OpenChemLib', '三维构象与分子量', 'BSD-3-Clause'],
  ],
  formats: FORMATS,
  formatOf: () => (!editing && !sketched && src && src.kind) || (editing || view === '2d' ? 'cdx' : 'pdb'),
  // every format the file can become, whichever view is shown: a molecule with a flat drawing offers the drawing's
  // SVG and PDF in 3D, and its 3D structure in 2D (saved as a copy, the window staying on its file). PNG is a picture of
  // the view that is shown. What can't be written just now is listed dimmed, with its reason (formatOff)
  // a drawing being edited is saved as a drawing: its 3D formats come once it is done
  formatsFor: () =>
    editing
      ? ['cdx', 'cdxml', 'mol', 'svg', 'pdf', 'png']
      : drawing
        ? ['cdx', 'cdxml', 'mol', 'pdb', 'cif', 'sdf', 'xyz', 'svg', 'pdf', 'png']
        : ['pdb', 'cif', 'sdf', 'xyz', 'png'],
  formatOff,
  // the family looks only at what follows the last dot: a gzipped file that isn't a structure is refused here, before
  // anything unsaved is asked about
  canOpen: (path) => (STRUCTURE_NAME.test(baseName(path)) ? familyCanOpen(path) : 'refused'),
  cantOpen: {
    damaged: '文件已损坏，或并非有效的分子结构文件。',
    smallcif: '暂不支持小分子晶体 CIF 文件。',
    nomol: '未检测到可显示的分子结构。',
  },
  open: openMolecule,
  show: (r) => hold(r._m, r.size, r._handOff),
  newFile: { label: '新建结构式', run: () => newSketch() },
  beforeSaveAs: () => editor && editor.finishWriting(),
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
    if (FORMATS[fmt].export || (r && r.exported) || !written) return;
    sketched = false;
    src = { kind: fmt, bytes: written.bytes, asm: asmAt, model: modelAt };
    fileSize = written.bytes.length;
    fillInfo();
  },
  saveRows,
  // the dotany command's questions (src/job.js), answered from the structure as it opened
  job: {
    // the view it opens in (a ChemDraw drawing's flat one) is drawn before anything is asked of it
    opened: () => viewing,
    info: () => {
      const several = !!drawing && drawing.mols > 1;
      return infoOf(mol, {
        formula: several ? '' : mol.facts ? mol.facts.formula : mol.polymerish ? '' : M.formulaOf(mol).text,
        residues: mol.polymerish ? M.residuesOf(mol) : 0,
      });
    },
    // the picture Save As makes as PNG: the stage in 3D, the drawing in 2D
    async look(job, kit) {
      takeOptions(job);
      const name = 'molecule.png';
      return { files: [{ n: 1, name, path: await kit.write(name, await bytesFor('png')) }] };
    },
    prepare: (job) => takeOptions(job),
  },
  saveNote: (fmt) =>
    formatOff(fmt)
      ? formatOff(fmt)
      : fmt === 'cdx' || fmt === 'cdxml'
        ? 'ChemDraw 格式，可在 ChemDraw 中继续编辑。'
        : fmt === 'mol'
          ? '保存原子、坐标与化学键。'
          : fmt === 'svg' || fmt === 'pdf'
            ? '矢量图形；键长与线宽遵循 ACS 1996 规范。'
            : fmt === 'png'
              ? ''
              : sameFile(fmt)
                ? '完整保留原始结构数据。'
                : fmt === 'xyz'
                  ? '仅保存元素与坐标；不含残基与化学键。'
                  : fmt === 'sdf'
                    ? '保存原子、坐标与化学键。'
                    : '仅保存当前模型的原子与坐标；不含其他注释。',
  keys,
});
const { stage } = shell;

// ---------- the stage ----------
const over = el('div', 'm-over'),
  overSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
overSvg.setAttribute('class', 'm-svg');
over.appendChild(overSvg);
stage.appendChild(over);
// the flat view: the drawing as SVG, moved and scaled as a whole. It is drawn in the page's text colour, so it follows
// the theme by itself
const flat = el('div', 'm-flat'),
  flatBox = el('div', 'm-flat-box');
flat.id = 'flatView';
flat.hidden = true;
flat.appendChild(flatBox);
stage.appendChild(flat);
// the dashed lines are drawn in the text colour and the depth cueing fades into the page, so both follow the theme
const onTheme = () => {
  if (!viewer) return;
  viewer.syncTheme();
  syncFogColor();
  if (mol) redraw(false);
};
new MutationObserver(onTheme).observe(root, { attributes: true, attributeFilter: ['data-theme', 'data-scheme'] });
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
  // the chips are closer together in a narrow window (styles.css)
  new ResizeObserver(place).observe(box);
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
    // every choice of the row is as wide as the widest: a shorter word than the panel's where that one is long
    ['ss', '二级结构::配色'],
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
// a small molecule's two views: flat, as it is drawn, and in space. Only there when the molecule can be drawn flat
const viewPick = pickGroup(
  [
    ['2d', '2D'],
    ['3d', '3D'],
  ],
  'view',
  (k) => setView(k)
);
const measureBtn = barBtn('measureBtn', 'ruler', '测量 · M', () => setMeasure(!measuring));
// the flat view's drawing can be edited
const editBtn = barBtn('editBtn', 'skEdit', '编辑', () => startEditing());
measureBtn.setAttribute('aria-pressed', 'false');
const pill = el('div', 'pill m-dock'),
  pillRow = el('div', 'pill-row');
const editSep = el('i', 'sep'),
  viewSep = el('i', 'sep'),
  schemeSep = el('i', 'sep'),
  measureSep = el('i', 'sep');
viewPick.box.hidden = viewSep.hidden = editSep.hidden = editBtn.hidden = true;
pillRow.append(viewPick.box, editSep, editBtn, viewSep, repPick.box, schemeSep, schemePick.box, measureSep, measureBtn);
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
  [
    ...(viewPick.box.hidden ? [] : [viewPick.box, viewSep]),
    ...(editBtn.hidden ? [] : [editSep, editBtn]),
    repPick.box,
    measureSep,
    schemePick.box,
    measureSep,
    measureBtn,
  ].reduce((w, e) => w + outer(e), 0)
  + 2 * 5
  + 14;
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
// ---------- the flat view: the drawing, moved by dragging, scaled by the wheel ----------
let flatAt = { z: 1, x: 0, y: 0 },
  flatMoved = false;
// the room the drawing has: the stage less an open panel on the right and the dock below
function flatRoom() {
  const w = stage.clientWidth - panelW(),
    h = stage.clientHeight - 96 - risen();
  return {
    w: Math.max(40, w - 96),
    h: Math.max(40, h - 48),
    cx: w / 2,
    cy: (stage.clientHeight - 96 - risen()) / 2 + 24,
  };
}
// the whole drawing in the room, never larger than twice its own size: a small molecule stays the size of a drawing
function flatFit() {
  if (!drawing || !drawing.w) return { z: 1, x: 0, y: 0 };
  const r = flatRoom(),
    z = Math.min(2, r.w / drawing.w, r.h / drawing.h);
  return { z, x: r.cx - (drawing.w * z) / 2, y: r.cy - (drawing.h * z) / 2 };
}
function flatPlace(to, timing) {
  const from = flatAt;
  flatAt = to;
  const t = `translate(${to.x}px, ${to.y}px) scale(${to.z})`;
  if (timing && !reduce)
    flatBox.animate([{ transform: `translate(${from.x}px, ${from.y}px) scale(${from.z})` }, { transform: t }], timing);
  flatBox.style.transform = t;
}
const flatRefit = (timing) => {
  flatMoved = false;
  flatPlace(flatFit(), timing);
};
// a drawing, made the first time the flat view is shown: Indigo is fetched then, not before
async function flatReady(d) {
  if (d.svg) return;
  if (d.input == null) d.input = await C.flatten(d.molfile, d.flat);
  Object.assign(d, await C.svgForPage(d.input));
}
function showFlat() {
  flatBox.innerHTML = drawing.svg;
  const s = flatBox.firstElementChild;
  s.setAttribute('width', drawing.w);
  s.setAttribute('height', drawing.h);
  s.setAttribute('aria-hidden', 'true');
  showChosen();
  flatRefit();
  // where each molecule lies is worked out once the drawing is up, so a click finds it ready
  const d = drawing;
  if (d.mols > 1) setTimeout(() => drawing === d && partsOf(d), 0);
  // a drawing of several molecules says once, when it is first shown, that one of them can be picked
  if (d.mols > 1 && !d.told) {
    d.told = true;
    shell.say(T('点选图中分子，可查看其分子式、质量与三维结构。'));
  }
}

// ---------- drawing a structure: the editor (src/sketch), its dock, and handing a drawing back ----------
// A drawing shown flat can be edited (the pen in the dock), and a new one started from nothing (New). While it is
// edited the editor's SVG takes the stage's place and the dock holds the drawing tools; Done draws it again as the file
// will hold it, and gives it a shape in 3D. A drawing another program handed over (DotAny Text, for a structure in a
// Word document) opens straight into the editor, and Put Back writes it back for that program and closes the window.
const sketchHost = el('div', 'm-sketch');
sketchHost.hidden = true;
stage.appendChild(sketchHost);
let editing = false,
  editor = null,
  editsAtStart = 0,
  handOff = null,
  analysed = null,
  analyseTurn = 0,
  analyseTimer = 0;
// the file's own bytes stop being the drawing once it is edited
let sketched = false;
const editorReady = () =>
  (editor ||= createEditor(sketchHost, {
    onChange: () => {
      edits++;
      sketched = true;
      made = null;
      shell.changed();
      syncEditButtons();
      analyseSoon();
    },
    onChoose: () => fillInfo(),
  }));

// the tools, as the dock offers them: [key, icon, name]
const BOND_TOOLS = [
  ['select', 'skSelect', '选择'],
  ['single', 'skSingle', '单键'],
  ['double', 'skDouble', '双键'],
  ['triple', 'skTriple', '三键'],
  ['wedge', 'skWedge', '楔形键'],
  ['hash', 'skHash', '虚楔形键'],
];
const MARK_TOOLS = [
  ['arrow', 'skArrow', '箭头'],
  ['plus', 'skPlus', '加号'],
  ['text', 'skText', '文字'],
  ['erase', 'skErase', '擦除'],
];
const ATOMS = ['C', 'N', 'O', 'S', 'P', 'F', 'Cl', 'Br', 'I', 'H'];
const MORE_ATOMS = [
  'B',
  'Si',
  'Se',
  'Li',
  'Na',
  'K',
  'Mg',
  'Ca',
  'Al',
  'Sn',
  'Fe',
  'Cu',
  'Zn',
  'Pd',
  'Pt',
  'Ag',
  'Au',
  'Hg',
];
const MORE_RINGS = [
  ['6', '环己烷'],
  ['3', '环丙烷'],
  ['4', '环丁烷'],
  ['7', '环庚烷'],
  ['8', '环辛烷'],
];
// a choice of tools drawn as icons: the dock's choice, with an icon and a name to point at instead of words
function iconGroup(opts, idp, pick) {
  const g = pickGroup(
    opts.map(([k]) => [k, '']),
    idp,
    pick
  );
  g.btns.forEach((b, i) => {
    const [, n, tip] = opts[i];
    b.innerHTML = icon(n);
    b.classList.add('m-ic');
    b.setAttribute('aria-label', tip);
    b.dataset.tip = tip;
  });
  return g;
}
const useTool = (t, opt) => {
  editorReady().setTool(t, opt);
  syncTools();
};
const bondGroup = iconGroup(BOND_TOOLS, 'sk', (k) => useTool(k));
const ringGroup = iconGroup(
  [
    ['benzene', 'skBenzene', '苯环'],
    ['5', 'skPentagon', '环戊烷'],
    ['more', 'skMore', '更多环'],
  ],
  'skRing',
  (k) => {
    if (k !== 'more') useTool('ring', k);
    else
      shell.openPop(
        ringGroup.btns[2],
        MORE_RINGS.map(([value, label]) => ({ value, label })),
        (v) => useTool('ring', v),
        { up: true }
      );
  }
);
const markGroup = iconGroup(MARK_TOOLS, 'sk', (k) => useTool(k));
const atomGroup = pickGroup([...ATOMS.map((e) => [e, e]), ['more', '…']], 'skAtom', (k) => {
  if (k !== 'more') useTool('atom', k);
  else
    shell.openPop(
      atomGroup.btns[ATOMS.length],
      MORE_ATOMS.map((e) => ({ value: e, label: e, raw: true })),
      (v) => useTool('atom', v),
      { up: true }
    );
});
atomGroup.btns[ATOMS.length].dataset.tip = '更多元素';
const chargeGroup = iconGroup(
  [
    ['charge+', 'skPlusCharge', '正电荷'],
    ['charge-', 'skMinusCharge', '负电荷'],
  ],
  'sk',
  (k) => useTool(k)
);
const undoBtn = barBtn('skUndo', 'skUndo', '撤销 · {Mod+Z}', () => editor && editor.undo()),
  redoBtn = barBtn('skRedo', 'skRedo', '重做 · {Mod+Shift+Z}', () => editor && editor.redo()),
  tidyBtn = barBtn('skTidy', 'skTidy', '整理结构', () => tidySketch()),
  doneBtn = barBtn('skDone', 'skDone', '完成', () => finishEditing());
const sep = () => el('i', 'sep');
const editTop = el('div', 'pill-row m-row m-edit'),
  editRow = el('div', 'pill-row m-edit');
editTop.append(atomGroup.box, sep(), chargeGroup.box);
editRow.append(
  bondGroup.box,
  sep(),
  ringGroup.box,
  sep(),
  markGroup.box,
  sep(),
  undoBtn,
  redoBtn,
  tidyBtn,
  sep(),
  doneBtn
);
editTop.hidden = editRow.hidden = true;
pill.append(editTop, editRow);
const editGroups = [bondGroup, ringGroup, markGroup, atomGroup, chargeGroup];
// the dark block sits on the tool in use, in whichever group has it
function syncTools() {
  if (!editor) return;
  const t = editor.tool;
  bondGroup.set(BOND_TOOLS.some(([k]) => k === t) ? t : null);
  markGroup.set(MARK_TOOLS.some(([k]) => k === t) ? t : null);
  chargeGroup.set(t === 'charge+' || t === 'charge-' ? t : null);
  atomGroup.set(t === 'atom' ? (ATOMS.includes(editor.element) ? editor.element : 'more') : null);
  ringGroup.set(t === 'ring' ? (editor.ring === 'benzene' || editor.ring === '5' ? editor.ring : 'more') : null);
  const more = MORE_RINGS.find(([k]) => k === editor.ring);
  ringGroup.btns[2].dataset.tip = t === 'ring' && more ? more[1] : '更多环';
  atomGroup.btns[ATOMS.length].textContent = t === 'atom' && !ATOMS.includes(editor.element) ? editor.element : '…';
  atomGroup.place();
}
function syncEditButtons() {
  if (!editor) return;
  undoBtn.disabled = !editor.canUndo;
  redoBtn.disabled = !editor.canRedo;
  tidyBtn.disabled = !editor.sketch.atoms.length;
}

// the editor shown in the stage's place, and the dock turned to its tools
async function startEditing(sketch) {
  if (editing) return;
  const ed = editorReady();
  if (!sketch) {
    const d = drawing;
    let ket = d.sketchKet;
    if (!ket) {
      try {
        await flatReady(d);
        ket = await C.editable(d.input);
      } catch (e) {
        console.error(e);
        shell.say(T('无法编辑此结构式。'));
        return;
      }
    }
    if (drawing !== d || !opened) return;
    const r = SK.fromKet(ket);
    sketch = r.sketch;
    if (r.dropped) shell.say(T('图中部分内容无法编辑，保存时不会保留。'));
  }
  editing = true;
  editsAtStart = edits;
  ed.load(sketch);
  root.classList.add('sketching');
  setMeasure(false);
  shell.closePop();
  if (viewer) viewer.renderer.domElement.style.visibility = 'hidden';
  over.style.visibility = 'hidden';
  flat.hidden = true;
  sketchHost.hidden = false;
  partsBtn.hidden = true;
  if (partsSide.classList.contains('on')) partsBtn.click();
  const swap = () => {
    pillRow.hidden = modelRow.hidden = schemeRow.hidden = true;
    editTop.hidden = editRow.hidden = false;
  };
  if (reduce) swap();
  else dockGrow(swap);
  editGroups.forEach((g) => g.place());
  syncTools();
  syncEditButtons();
  ed.fit(flatRoom());
  if (!reduce) sketchHost.animate([{ opacity: 0 }, { opacity: 1 }], GROW);
  analyseSoon(0);
  fillInfo();
}
// the dock as it was, for the drawing as the file holds it
function stopEditing() {
  if (!editing) return;
  editing = false;
  if (editor) editor.finishWriting();
  root.classList.remove('sketching');
  sketchHost.hidden = true;
  editTop.hidden = editRow.hidden = true;
  pillRow.hidden = false;
  analysed = null;
}
// Done: the drawing made again from the sketch, flat as drawn, and its molecules as a structure; an untouched sketch
// leaves the drawing as it was
async function finishEditing() {
  if (!editing) return;
  editor.finishWriting();
  if (edits === editsAtStart && drawing) {
    dockGrow(() => stopEditing());
    await setView('2d', true);
    return;
  }
  const sketch = editor.sketch,
    ket = SK.toKet(sketch);
  let m;
  try {
    m = await sketchMolecule(ket, sketch);
  } catch (e) {
    console.error(e);
    shell.say(T('无法绘制该分子的二维结构。'));
    return;
  }
  if (!m) {
    sound();
    shell.say(T('尚未绘制结构式。'));
    return;
  }
  if (!editing) return;
  await stageReady();
  dockGrow(() => stopEditing());
  stageFor(m);
  drawing = m.drawing;
  viewPick.box.hidden = false;
  viewPick.btns.forEach((b) => (b.disabled = false));
  await setView('2d', true);
  fillInfo();
}
// a sketch as a structure the stage can hold: null when it has no molecule in it
async function sketchMolecule(ket, sketch) {
  await loadEngine();
  const d = await C.drawingOfKet(ket);
  if (!d.mols) return null;
  const m = M.parseSdf(d.molfile, 'mol');
  m.kind = 'chemdraw';
  m.format = 'CDX';
  m.title = '';
  m.facts = d.mols === 1 ? await C.facts(d.molfile).catch(() => null) : null;
  m.drawing = {
    input: ket,
    mols: d.mols,
    ket,
    keys: d.keys,
    all: m,
    chosen: null,
    pieces: [],
    sketchKet: ket,
  };
  Object.assign(m.drawing, await C.svgForPage(ket));
  m.drawing.sketchKet = SK.toKet(sketch);
  return m;
}
async function tidySketch() {
  if (!editor || !editor.sketch.atoms.length) return;
  try {
    const { sketch } = SK.fromKet(await C.tidy(SK.toKet(editor.sketch)));
    editor.replace(sketch);
  } catch (e) {
    console.error(e);
  }
}
// the molecules' formulas and masses, worked out a moment after the drawing stops changing
function analyseSoon(wait = 300) {
  clearTimeout(analyseTimer);
  analyseTimer = setTimeout(async () => {
    if (!editing) return;
    const turn = ++analyseTurn,
      ket = SK.toKet(editor.sketch);
    let list = [];
    try {
      list = editor.sketch.atoms.length ? await C.analysis(ket) : [];
    } catch (e) {
      console.error(e);
    }
    if (turn !== analyseTurn || !editing) return;
    analysed = list;
    fillInfo();
  }, wait);
}
// the facts of what is drawn: one structure's, the chosen structure's, or how many there are
// a formula as chemists write it, its counts lowered: C9H8O4 reads C₉H₈O₄
function lowered(formula) {
  const out = document.createDocumentFragment();
  for (const [, letters, count] of String(formula).matchAll(/(\D+)(\d*)/g)) {
    out.append(letters);
    if (count) out.append(el('sub', '', count));
  }
  return out;
}

function sketchInfo(row) {
  const s = editor.sketch,
    groups = SK.parts(s),
    list = analysed || [];
  const chosenAtoms = new Set(editor.chosen.filter((t) => t.kind === 'atom').map((t) => t.id));
  for (const t of editor.chosen)
    if (t.kind === 'bond') {
      const b = SK.bond(s, t.id);
      if (b) chosenAtoms.add(b.a);
    }
  const picked = groups.map((g, i) => (g.some((a) => chosenAtoms.has(a)) ? i : -1)).filter((i) => i >= 0);
  const at = groups.length === 1 ? 0 : picked.length === 1 ? picked[0] : -1;
  if (groups.length > 1) row('分子数', grouped(groups.length));
  const f = at >= 0 ? list[at] : null;
  if (f) {
    row('分子式', lowered(f.formula));
    row('分子量', num(+f.weight.toFixed(2)) + ' g/mol');
    row('精确质量', num(f.exact, { minimumFractionDigits: 4, maximumFractionDigits: 4 }));
    row(
      '元素组成',
      f.composition
        .map(([e, p]) => `${e}\u00a0${num(p, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`)
        .join(' · ')
    );
  }
  return groups.length > 1 && at < 0;
}

// a new drawing, empty, in a window of its own name
const NEW = '\u0000new';
const newSketch = () => shell.openPath(NEW + T('未命名') + '.cdx');

// Put Back: the drawing written for the program that handed it over, then the window closes
async function handBack() {
  if (!handOff) return;
  if (editor) editor.finishWriting();
  const ket = editing ? SK.toKet(editor.sketch) : drawing && (drawing.sketchKet || drawing.ket);
  let ok = false;
  try {
    if (!ket || !(await C.drawingOfKet(ket)).mols) {
      sound();
      shell.say(T('尚未绘制结构式。'));
      return;
    }
    shell.setState('正在保存到文档…');
    // the size on the page is the drawing's at print size (a bond of 14.4 pt); the picture is made four times larger
    const svg = new TextDecoder().decode(await C.exportDrawing(ket, 'svg')),
      size = (k) => {
        const m = svg.match(new RegExp(`<svg[^>]*\\b${k}="([\\d.]+)(pt|px)?"`));
        return m ? (m[2] === 'pt' ? +m[1] : +m[1] * 0.75) : 0;
      },
      width = size('width'),
      height = size('height');
    const png = await C.exportDrawing(ket, 'png', {
        tall: Math.max(200, Math.min(2400, Math.round((height / 0.75) * 4))),
        clear: true,
      }),
      cdx = await C.writeDrawing(ket, 'cdx'),
      facts = new TextEncoder().encode(JSON.stringify({ width, height }));
    ok =
      (await own.handBack(handOff.path, '结构式-new.cdx', cdx))
      && (await own.handBack(handOff.path, '结构式-new.png', png))
      && (await own.handBack(handOff.path, '结构式-new.json', facts))
      && (await own.handBack(handOff.path, 'done', new Uint8Array()));
  } catch (e) {
    console.error(e);
  }
  shell.setState('');
  if (!ok) {
    shell.say(T('未能保存到文档。'));
    return;
  }
  savedAt = edits;
  shell.changed();
  closeWindow();
}
const returnBtn = shell.headButton('returnBtn', 'skReturn', '保存到文档');
returnBtn.classList.add('m-return');
returnBtn.hidden = true;
returnBtn.addEventListener('click', () => {
  sound();
  handBack();
});

// ---------- picking one molecule of a drawing of several: it is seen alone in 3D, and its facts are shown ----------
const partsOf = (d) => (d.parts ||= C.drawingParts(d.ket, d.keys, d.svg).catch((e) => (console.error(e), [])));
// the molecule under a point of the drawing (in the drawing's px): the smallest box that holds it, a little enlarged
async function partAt(x, y) {
  const parts = await partsOf(drawing),
    pad = 4;
  let best = null,
    area = Infinity;
  parts.forEach((p, i) => {
    const b = p.box;
    if (!b || x < b[0] - pad || x > b[2] + pad || y < b[1] - pad || y > b[3] + pad) return;
    const a = (b[2] - b[0]) * (b[3] - b[1]);
    if (a < area) ((best = i), (area = a));
  });
  return best;
}
// a molecule of drawing d alone: its molfile and facts (none for one OpenChemLib can't count, such as a generic R1),
// and when first seen in 3D its shape in space
async function pieceOf(d, i) {
  const p = (d.pieces[i] ||= {});
  p.ready ||= (async () => {
    const molfile = await C.moleculeOf(d.ket, d.keys[i]);
    p.facts = await C.facts(molfile).catch(() => null);
    p.molfile = molfile;
  })().catch((e) => {
    p.ready = null;
    throw e;
  });
  await p.ready;
  return p;
}
async function shapeOf(d, i) {
  const p = await pieceOf(d, i);
  // a lone atom or ion has no shape to build; it is shown where it was drawn
  p.shaped ||= C.shape3d(p.molfile)
    .catch(() => null)
    .then((shape) => {
      const m = M.parseSdf(shape || p.molfile, 'mol');
      return Object.assign(m, {
        kind: 'chemdraw',
        format: d.all.format,
        title: '',
        facts: p.facts,
        source: d.all.source,
      });
    });
  return p.shaped;
}
// the chosen molecule drawn again over the drawing, in the accent colour; the one let go fades as the new one comes
function showChosen(soft) {
  const letGo = () =>
    flatBox.querySelectorAll('.m-flat-pick').forEach((old) => {
      // one already fading when the next is let go is simply gone, so only one ever fades
      if (old.classList.contains('going')) return old.remove();
      if (!soft || reduce) return old.remove();
      old.classList.add('going');
      old.animate([{ opacity: 1 }, { opacity: 0 }], QUICK).onfinish = () => old.remove();
    });
  const i = drawing && drawing.chosen;
  if (i == null || !drawing.parts) return letGo();
  drawing.parts.then((parts) => {
    if (!drawing || drawing.chosen !== i) return;
    letGo();
    if (!parts[i] || !parts[i].svg) return;
    const pick = el('div', 'm-flat-pick');
    pick.innerHTML = parts[i].svg;
    const s = pick.firstElementChild;
    s.setAttribute('width', drawing.w);
    s.setAttribute('height', drawing.h);
    flatBox.appendChild(pick);
    if (soft && !reduce) pick.animate([{ opacity: 0 }, { opacity: 1 }], QUICK);
  });
}
async function choose(i) {
  const d = drawing;
  if (!d || d.chosen === i) return;
  d.chosen = i;
  showChosen(true);
  if (i != null) await pieceOf(d, i).catch((e) => console.error(e));
  if (drawing === d && d.chosen === i) fillInfo(true);
}
{
  let drag = null;
  // a point of the window in the drawing's own px
  const inDrawing = (e) => {
    const r = flat.getBoundingClientRect();
    return [(e.clientX - r.left - flatAt.x) / flatAt.z, (e.clientY - r.top - flatAt.y) / flatAt.z];
  };
  const several = () => drawing && drawing.mols > 1 && drawing.parts;
  let hover = 0;
  flat.addEventListener('pointerdown', (e) => {
    shell.closePop();
    if (e.button) return;
    drag = { x: e.clientX, y: e.clientY, at: flatAt, moved: false };
    flat.setPointerCapture(e.pointerId);
  });
  flat.addEventListener('pointermove', (e) => {
    if (!drag) {
      // over a molecule of a drawing of several, the pointer says it can be picked
      if (!several()) return;
      const n = ++hover;
      partAt(...inDrawing(e)).then((i) => n === hover && flat.classList.toggle('over-mol', i != null));
      return;
    }
    if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 4) return;
    drag.moved = flatMoved = true;
    flatPlace({ ...drag.at, x: drag.at.x + e.clientX - drag.x, y: drag.at.y + e.clientY - drag.y });
  });
  // a click that didn't move picks the molecule under it, or, on empty paper, none
  flat.addEventListener('pointerup', async (e) => {
    const was = drag;
    drag = null;
    const d = drawing;
    if (!was || was.moved || !(d && d.mols > 1)) return;
    const i = await partAt(...inDrawing(e));
    if (drawing !== d) return;
    if (i !== d.chosen) sound();
    choose(i);
  });
  flat.addEventListener('pointercancel', () => (drag = null));
  // the wheel scales about the pointer, from a quarter of the fitted size up to eight times the drawing's own
  flat.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const r = flat.getBoundingClientRect(),
        px = e.clientX - r.left,
        py = e.clientY - r.top,
        fit = flatFit().z,
        z = Math.min(8, Math.max(fit / 4, flatAt.z * Math.exp(-e.deltaY * 0.0015))),
        k = z / flatAt.z;
      flatMoved = true;
      flatPlace({ z, x: px - (px - flatAt.x) * k, y: py - (py - flatAt.y) * k });
    },
    { passive: false }
  );
  // a double click puts the whole drawing back in view, as it does the structure in 3D
  flat.addEventListener('dblclick', () => {
    sound();
    flatRefit(MOVE);
  });
  // the drawing keeps its place when the window or a panel changes the room, unless the person has moved it
  new ResizeObserver(() => {
    if (view === '2d' && !flatMoved) flatRefit();
  }).observe(stage);
  [partsSide, infoSide].forEach((p) =>
    new MutationObserver(() => {
      if (view === '2d' && !flatMoved) flatRefit(MOVE);
    }).observe(p, { attributes: true, attributeFilter: ['class'] })
  );
}
// what the dock holds in each view: in the flat one only the choice of view, since colours, styles and measuring are
// all about the shape in space
function dockFor(two) {
  repPick.box.hidden = measureSep.hidden = measureBtn.hidden = two;
  editBtn.hidden = editSep.hidden = !two || !drawing;
  viewSep.hidden = two || viewPick.box.hidden;
  placeScheme(!two && !!mol && mol.polymerish, false);
}
// back to the stage as it is for every structure: no flat view, the dock as it was
function leaveFlat() {
  view = '3d';
  flat.hidden = true;
  flatBox.textContent = '';
  viewPick.box.hidden = true;
  root.classList.remove('flat-view');
  stopEditing();
  dockFor(false);
  if (viewer) viewer.renderer.domElement.style.visibility = '';
  over.style.visibility = '';
}
// each switch of view, or file, is a turn: a switch still waiting for its drawing or its 3D shape when another comes
// is dropped, and so is the word beside the file's name that it is waiting
let viewTurn = 0,
  waitTurn = 0;
const waitOver = () => {
  if (!waitTurn) return;
  waitTurn = 0;
  shell.setState('');
};
async function setView(k, now) {
  const d = drawing,
    turn = ++viewTurn;
  waitOver();
  if (!d) return;
  // the view already shown: a switch still on its way is dropped, and the dock says so
  if (k === view && !now) {
    viewPick.set(view);
    return;
  }
  const stale = () => turn !== viewTurn || drawing !== d || !opened;
  if (d.ket && k === '3d') {
    // a ChemDraw file is held flat, as drawn; its molecule is given a shape the first time it is seen in 3D. A drawing
    // of several molecules has no one shape in space: the one picked in it is shown
    const i = d.mols === 1 ? 0 : d.chosen;
    if (i == null) {
      viewPick.set(view);
      sound();
      shell.say(T('点选图中分子，可查看其三维结构。'));
      return;
    }
    // a shape that isn't ready at once (a large molecule takes seconds) is said to be on its way, beside the file's name;
    // the dock moves to 3D at once, so 2D, clicked meanwhile, takes the switch back
    viewPick.set(k);
    const shaping = shapeOf(d, i).catch((e) => (console.error(e), null)),
      said = setTimeout(() => {
        if (turn !== viewTurn) return;
        waitTurn = turn;
        shell.setState('正在生成三维结构…');
      }, 300);
    const m = await shaping;
    clearTimeout(said);
    if (waitTurn === turn) waitOver();
    if (stale()) return;
    if (!m) {
      viewPick.set(view);
      shell.say(T('无法生成该分子的三维结构。'));
      return;
    }
    stageFor(m);
  } else if (d.ket && mol !== d.all) {
    base = mol = d.all;
    made = null;
  }
  if (k === '2d') {
    try {
      await flatReady(d);
    } catch (e) {
      console.error(e);
      if (drawing === d) viewPick.btns.find((b) => b.dataset.k === '2d').disabled = true;
      if (turn === viewTurn) {
        viewPick.set(view);
        shell.say(T('无法绘制该分子的二维结构。'));
      }
      return;
    }
    if (stale()) return;
  }
  const two = k === '2d',
    turned = view !== k;
  view = k;
  viewPick.set(k);
  setMeasure(false);
  picked = null;
  if (two) {
    if (partsSide.classList.contains('on')) partsBtn.click();
    if (!flatBox.firstChild || turned || now) showFlat();
  }
  partsBtn.hidden = two || !mol.groups.length;
  root.classList.toggle('flat-view', two);
  if (now || reduce) dockFor(two);
  else dockGrow(() => dockFor(two));
  [repPick, schemePick, viewPick].forEach((g) => g.place());
  // the stage's canvas keeps its size while it is out of sight, so coming back to 3D needs no new layout
  const canvas = viewer.renderer.domElement;
  canvas.style.visibility = over.style.visibility = two ? 'hidden' : '';
  flat.hidden = !two;
  if (!now && !reduce && turned) (two ? flat : canvas).animate([{ opacity: 0 }, { opacity: 1 }], GROW);
  viewer.dirty = true;
  refitScheme();
  fillInfo(!now);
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
      const d = el('div'),
        dd = el('dd', 'dyn');
      // a formula comes as markup (its counts lowered), the rest as words
      if (v instanceof Node) dd.append(v);
      else dd.textContent = v;
      d.append(el('dt', 'dyn', T(k)), dd);
      dl.appendChild(d);
    };
  // a drawing being edited: what it holds, worked out as it changes
  if (editing) {
    const several = sketchInfo(row);
    if (fileSize) row('文件大小', money(fileSize));
    body.appendChild(dl);
    if (several) body.appendChild(el('p', 'side-note dyn', T('选中结构式以查看分子式与质量。')));
    return;
  }
  const chains = mol.groups.filter((g) => g.kind === 'chain').length;
  row('格式', mol.format);
  row('标题', mol.title);
  if (asmChoices().length) row('当前显示', asmName(asmAt));
  row('实验方法', mol.method ? T(mol.method) : '');
  if (mol.resolution) row('分辨率', ang(mol.resolution));
  // the flat view of a ChemDraw file describes the drawing (its atoms, hydrogens left out, and its flat extent say
  // nothing), and in a drawing of several molecules the one picked in it
  const sheet = !!drawing && !!drawing.ket && view === '2d',
    several = sheet && drawing.mols > 1,
    chosen = several && drawing.chosen != null && drawing.pieces[drawing.chosen],
    facts = several ? chosen && chosen.facts : mol.facts;
  if (!sheet) row('原子数', grouped(mol.atoms.length));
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
  if (several) row('分子数', grouped(drawing.mols));
  // a drawing of several molecules is laid out on a page: its size in ångströms would mean nothing
  if (!sheet) {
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
  // one small molecule: its formula and masses. From a drawing they count the hydrogens it leaves implicit; the exact
  // mass is the monoisotopic one, what a mass spectrometer reads
  if (facts) {
    row('分子式', lowered(facts.formula));
    row('分子量', num(+facts.weight.toFixed(2)) + ' g/mol');
    row('精确质量', num(facts.exact, { minimumFractionDigits: 4, maximumFractionDigits: 4 }));
  } else if (!mol.polymerish && !sheet && !(drawing && drawing.mols > 1)) {
    const f = M.formulaOf(mol);
    row('分子式', lowered(f.text));
    row('分子量', num(+f.weight.toFixed(2)) + ' g/mol');
  }
  row('文件大小', money(fileSize));
  body.appendChild(dl);
  // nothing picked yet in a drawing of several: what a pick shows here
  if (several && !chosen)
    body.appendChild(el('p', 'side-note dyn', T('点选图中分子，可查看其分子式、质量与三维结构。')));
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
// soft: the panel eases to its new height and the rows that changed fade in, as a molecule is picked in a drawing
function fillInfo(soft) {
  if (!opened || !infoSide.classList.contains('on')) return;
  const y = infoSide.scrollTop,
    rowsOf = () => [...infoSide.querySelectorAll('.info-list > div')],
    was = new Set(rowsOf().map((r) => r.textContent));
  const change = () => {
    fill(infoSide, 'info');
    infoSide.scrollTop = y;
  };
  if (soft) shell.morph(infoSide, change, () => rowsOf().filter((r) => !was.has(r.textContent)));
  else change();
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
  // a new drawing: nothing to read, and no file yet
  if (path.startsWith(NEW)) return { status: 'ok', path: '', dir: '', name: path.slice(NEW.length), size: 0, _m: null };
  // a drawing handed over by another program opens to be edited, even with nothing drawn in it yet
  const given = DRAWING_NAME.test(name) ? await own.handOff(path).catch(() => null) : null;
  let buf;
  try {
    buf = await own.readMolecule(path);
  } catch (e) {
    return { status: ['missing', 'refused'].includes(String(e)) ? String(e) : 'damaged' };
  }
  let m;
  try {
    await stageReady();
    if (DRAWING_NAME.test(name)) m = await readDrawing(new Uint8Array(buf), name);
    else m = await withFlat(M.readMolecule(new Uint8Array(buf), name));
  } catch (e) {
    if (e && e.message === 'nomol' && given) m = null;
    else if (e && e.message === 'nomol') return { status: 'nomol' };
    else if (!M) {
      console.error(e);
      return { status: 'damaged' };
    } else if (e instanceof M.NotMolecule && e.message === 'smallcif') return { status: 'smallcif' };
    else return { status: 'damaged' };
  }
  if (seq !== openSeq) return { status: 'abandoned' };
  const r = await own.adoptMolecule(path);
  if (given) return { ...r, name: T('结构式') + ' · ' + (given.from || r.name), _m: m, _handOff: { ...given, path } };
  return { ...r, _m: m };
}
// a ChemDraw file: its drawing for the flat view and its molecules, flat as drawn, as a structure. A molecule is given a
// shape in space when it is first seen in 3D (setView)
async function readDrawing(bytes, name) {
  const d = await C.readDrawing(bytes, name),
    m = M.parseSdf(d.molfile, 'mol');
  m.kind = 'chemdraw';
  m.format = /\.cdxml(\.gz)?$/i.test(name) ? 'CDXML' : 'CDX';
  m.title = '';
  m.facts = d.mols === 1 ? await C.facts(d.molfile).catch(() => null) : null;
  // a drawing of several molecules keeps Indigo's JSON of it, to find each molecule and take it out alone, and the
  // structure of them all, which is what the flat view describes and saves as SDF
  m.drawing = { input: d.input, mols: d.mols, ket: d.ket, keys: d.keys, all: m, chosen: null, pieces: [] };
  Object.assign(m.drawing, await C.svgForPage(d.input));
  return m;
}
// one small molecule in an SDF or MOL file can be seen flat too, and its masses count the hydrogens the file leaves
// out. A file that holds only a flat drawing (every z is 0) is given a shape in space, so 3D isn't a flat sheet
async function withFlat(m) {
  if (!['sdf', 'mol'].includes(m.kind) || m.polymerish || m.models.length > 1) return m;
  const rec = new TextDecoder().decode(m.source).split(/^\$\$\$\$\s*$/m)[0],
    wasFlat = !!m.flat;
  try {
    m.facts = await C.facts(rec);
    if (wasFlat) {
      const shape = await C.shape3d(rec);
      if (shape) {
        const s = M.parseSdf(shape, m.kind);
        Object.assign(s, { source: m.source, format: m.format, title: m.title, facts: m.facts });
        m = s;
      }
    }
    // a flat record is drawn as the person drew it; one with depth is laid out flat first
    m.drawing = { molfile: rec, flat: wasFlat, mols: 1 };
  } catch (e) {
    // without its chemistry the structure still opens, in 3D as it always did
    console.error(e);
  }
  return m;
}
function syncModelRow() {
  modelRow.hidden = !mol || mol.models.length < 2;
  if (!mol) return;
  modelSlider.max = mol.models.length;
  modelSlider.value = modelAt + 1;
  syncModelNum();
  syncPads();
}
// a structure on the stage, with the way it is first drawn: for a file as it opens, and for the molecule picked in a
// drawing of several
function stageFor(m) {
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
  made = null;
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
}
function hold(m, size, given) {
  handOff = given || null;
  returnBtn.hidden = !handOff;
  sketched = false;
  // a new drawing, or a handed-over one with nothing in it yet: the editor, empty
  if (!m) {
    stopEditing();
    leaveFlat();
    if (viewer) viewer.clear();
    base = mol = null;
    drawing = null;
    src = null;
    made = null;
    fileSize = size || 0;
    opened = true;
    edits = savedAt = 0;
    startEditing(SK.emptySketch());
    return;
  }
  stopEditing();
  stageFor(m);
  fileSize = size;
  src = { kind: KIND[base.kind] || '', bytes: base.source, asm: -1, model: null };
  opened = true;
  edits = savedAt = 0;
  m = mol;
  // a ChemDraw file opens flat, as it was drawn; any other structure in space
  drawing = m.drawing || null;
  view = '3d';
  flatBox.textContent = '';
  viewPick.box.hidden = !drawing;
  viewPick.btns.forEach((b) => (b.disabled = false));
  viewing = null;
  if (drawing) viewing = setView(m.kind === 'chemdraw' || handOff ? '2d' : '3d', true);
  else leaveFlat();
  if (handOff && drawing) viewing = viewing.then(() => opened && drawing && startEditing());
  refitScheme();
  if (!reduce) viewer.renderer.domElement.animate([{ opacity: 0 }, { opacity: 1 }], GROW);
}
function goEmpty() {
  viewTurn++;
  stopEditing();
  handOff = null;
  returnBtn.hidden = true;
  waitOver();
  setMeasure(false);
  shell.closePop();
  opened = false;
  picked = null;
  if (viewer) viewer.clear();
  leaveFlat();
  drawing = null;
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
  if (editing && opened && editor && !document.querySelector('.dlg.on, .set.on, .ask-wrap.on, .pop.on')) {
    if (editor.key(e)) {
      e.preventDefault();
      sound();
      return;
    }
  }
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
    if (view === '2d' && drawing && drawing.chosen != null) {
      sound();
      choose(null);
    }
    return;
  }
  if (document.querySelector('.dlg.on, .set.on, .ask-wrap.on')) return;
  if ((k === 'm' || k === 'M') && view === '3d') {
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
const STRUCTURE = new Set(['pdb', 'cif', 'xyz']);
// a ChemDraw file shown flat: its 3D formats hold the molecule as it is seen in 3D, given a shape when it is saved
const shapedIn2d = (fmt) => view === '2d' && !!drawing && !!drawing.ket && STRUCTURE.has(fmt);
// the drawing's own pictures, asked for while the stage shows 3D
const flatFrom3d = (fmt) => view !== '2d' && !!drawing && (fmt === 'svg' || fmt === 'pdf');
// why the file can't be saved as fmt just now, or ''
function formatOff(fmt) {
  if (!mol || editing) return '';
  // its counts line holds three digits, so a protein doesn't fit
  if (fmt === 'sdf' && !sdfFits()) return '原子或化学键数量超过 999；无法保存为 SDF。';
  if (shapedIn2d(fmt) && drawing.mols > 1 && drawing.chosen == null) return '请先在图中点选一个分子。';
  if (flatFrom3d(fmt) && (viewPick.btns.find((b) => b.dataset.k === '2d') || {}).disabled)
    return '无法绘制该分子的二维结构。';
  return '';
}
// the file's own bytes, when it is shown as the file holds it (not as an assembly) and saved in its own format; bytes
// this program wrote hold one model, so they are the file only while that model is shown
const sameFile = (fmt) =>
  !sketched
  && !!src
  && !!src.bytes
  && src.kind === fmt
  && src.asm === asmAt
  && (src.model == null || src.model === modelAt);
// the drawing as the editor holds it, or as the file's drawing reads
async function currentKet() {
  if (editing) return SK.toKet(editor.sketch);
  if (drawing.sketchKet) return drawing.sketchKet;
  if (drawing.ket) return drawing.ket;
  await flatReady(drawing);
  return C.editable(drawing.input);
}
async function bytesFor(fmt) {
  if (sameFile(fmt)) return src.bytes;
  // a drawing in its own formats, and while it is edited its pictures too, are made from the drawing as edited
  if (fmt === 'cdx' || fmt === 'cdxml' || fmt === 'mol' || (editing && FORMATS[fmt].export)) {
    const key = [fmt, edits, sharpKey, transparentOn].join('|');
    if (made && made.key === key) return made.bytes;
    const ket = await currentKet(),
      bytes = FORMATS[fmt].export
        ? await C.exportDrawing(ket, fmt, { tall: +sharpKey, clear: transparentOn })
        : await C.writeDrawing(ket, fmt);
    made = { key, bytes };
    return bytes;
  }
  // the flat view's pictures are Indigo's drawing, in black, at print size (SVG, PDF) or as tall as asked (PNG); the
  // drawing is made first when the stage shows 3D
  if ((view === '2d' && FORMATS[fmt].export) || flatFrom3d(fmt)) {
    if (!drawing.input || !drawing.svg) await flatReady(drawing);
    const key = [fmt, sharpKey, transparentOn].join('|');
    if (made && made.key === key) return made.bytes;
    const bytes = await C.exportDrawing(drawing.input, fmt, { tall: +sharpKey, clear: transparentOn });
    made = { key, bytes };
    return bytes;
  }
  if (fmt === 'png') {
    const { blob } = await viewer.snapshot(+sharpKey, transparentOn);
    return new Uint8Array(await blob.arrayBuffer());
  }
  const write = { pdb: M.writePdb, cif: M.writeCif, sdf: M.writeSdf, xyz: M.writeXyz }[fmt];
  if (shapedIn2d(fmt)) {
    const i = drawing.mols === 1 ? 0 : drawing.chosen,
      key = ['shaped', fmt, i].join('|');
    if (made && made.key === key) return made.bytes;
    const m = await shapeOf(drawing, i);
    const bytes = write(m, 0);
    made = { key, bytes };
    return bytes;
  }
  const key = [fmt, asmAt, modelAt].join('|');
  if (made && made.key === key) return made.bytes;
  const bytes = write(mol, modelAt);
  made = { key, bytes };
  return bytes;
}
// the new file's size: exact for the structure formats, from the bytes themselves; a fair guess for a picture
async function estimate(fmt) {
  if (editing || fmt === 'cdx' || fmt === 'cdxml' || fmt === 'mol') return (await bytesFor(fmt)).length;
  if (!mol) return null;
  if (view === '2d' && fmt === 'png') {
    // line art on a plain page packs small
    const w = (+sharpKey * drawing.w) / Math.max(1, drawing.h);
    return Math.round(w * +sharpKey * (transparentOn ? 0.03 : 0.04));
  }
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
// a job's picture options, as the card's rows would have set them
function takeOptions(job) {
  const o = pictureOptions(job.args && job.args.options, { size: sharpKey, transparent: transparentOn });
  if (o.size !== sharpKey || o.transparent !== transparentOn) made = null;
  sharpKey = o.size;
  transparentOn = o.transparent;
}
async function saveTo(path, fmt) {
  const bytes = await bytesFor(fmt);
  written = { bytes };
  // a picture isn't the structure: the Rust side leaves it off the recent list, and the family keeps the window on the
  // structure
  // a format of the other view is a copy: the window stays on the file it shows
  const copy = shapedIn2d(fmt) || flatFrom3d(fmt);
  const r = await own.saveMolecule(path, bytes, !!FORMATS[fmt].export || copy);
  return copy && r && r.status === 'saved' ? { ...r, exported: true } : r;
}

// ---------- language ----------
shell.onLang(() => {
  refitScheme();
  editGroups.forEach((g) => g.place());
  syncTools();
  if (opened) {
    [repPick, schemePick, viewPick].forEach((g) => g.place());
    syncModelNum();
    picked = null;
    refill();
    viewer.dirty = true;
  }
});
if (document.fonts && document.fonts.ready)
  document.fonts.ready.then(() => {
    [repPick, schemePick, viewPick].forEach((g) => g.place());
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
    get view() {
      return view;
    },
    get drawing() {
      return drawing;
    },
    get flatAt() {
      return flatAt;
    },
    get editor() {
      return editor;
    },
    get editing() {
      return editing;
    },
    get analysed() {
      return analysed;
    },
    startEditing,
    finishEditing,
    handBack,
    useTool,
    newSketch,
    setView,
    choose,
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

// ---------- the view on paper, and on the clipboard: a picture of it as Save As draws a PNG, on white ----------
const paper = el('div', 'print-sheet');
document.body.appendChild(paper);
async function printView() {
  const blob = await viewPicture();
  if (!blob) return;
  const im = el('img');
  im.src = URL.createObjectURL(blob);
  await new Promise((ok) => {
    im.onload = im.onerror = ok;
  });
  paper.replaceChildren(im);
  printWindow();
}
// the clipboard is asked at once, while the click still counts as the person's (WebKit insists); the picture follows
function copyView() {
  const png = viewPicture().then((b) => b || Promise.reject(new Error('nothing open')));
  navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]).then(
    () => shell.say(T('已复制')),
    () => shell.say(T('未能复制。'))
  );
}
async function viewPicture() {
  if (!mol) return null;
  if (view === '2d') {
    if (!drawing.input || !drawing.svg) await flatReady(drawing);
    const bytes = await C.exportDrawing(drawing.input, 'png', { tall: 2160, clear: false });
    return new Blob([bytes], { type: 'image/png' });
  }
  return (await viewer.snapshot(2160, false)).blob;
}
