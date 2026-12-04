// DotAny Molecule: a PDB structure on the family's page. The window around it, from the top bar to settings and the
// save card, is shared/web; the stage, the dock, the chains and the facts are here. three.js and the reader are
// loaded when a structure is opened, never with the empty window.

import { createShell } from '@dotany/web/shell.js';
import { el, icon, reduce, root, sound } from '@dotany/web/shared.js';
import { T, num, size as sizeText } from '@dotany/web/i18n.js';
import { chips, toggleRow } from '@dotany/web/parts.js';
import { baseName } from '@dotany/web/paths.js';
import { LUCIDE } from './icons.js';
import * as own from './backend.js';
import en from './lang/en.json';

let viewer = null,
  THREE = null,
  P = null,
  TJ = null,
  enginePromise = null,
  prepared = null;
const loadEngine = () =>
  (enginePromise ||= Promise.all([import('./viewer.js'), import('./pdb.js'), import('./traj.js')]).then(
    ([v, p, tj]) => {
      THREE = v.THREE;
      P = p;
      TJ = tj;
      return v;
    },
    (e) => {
      enginePromise = null;
      throw e;
    }
  ));

const WORDS = { en };
const FORMATS = { png: { ext: '.png', label: 'PNG', export: true } };
const MOVE = { duration: 240, easing: 'cubic-bezier(.2,.7,.2,1)' };
const grouped = (n) => num(Math.round(n));
const money = (b) => sizeText(b, { zero: true, gb: true });
const TRAJ_EXT = new Set(['dcd', 'trj', 'xtc', 'trr', 'nc']);
const extOf = (p) =>
  String(p || '')
    .split('.')
    .pop()
    .toLowerCase();
const isTraj = (p) => TRAJ_EXT.has(extOf(p));

// ---------- what is open ----------
let opened = false,
  model = null,
  fileSize = 0,
  openSeq = 0;
// the trajectory paired with the open structure, and where it is playing
let traj = null,
  frame = 0,
  playing = false,
  playTimer = 0;

const shell = createShell({
  name: 'DotAny Molecule',
  icons: LUCIDE,
  words: WORDS,
  notices: () => import('./notices.generated.js'),
  dropTitle: '拖拽分子结构至此',
  fileKind: '分子结构',
  licences: [['three.js', '三维渲染引擎', 'MIT']],
  formats: FORMATS,
  formatOf: () => 'png',
  formatsFor: () => ['png'],
  cantOpen: {
    damaged: '文件已损坏，或并非有效的 PDB 文件。',
    empty: '这个文件里没有可显示的原子。',
    needStructure: '先打开结构文件（PDB），轨迹才有原子和键可配。',
  },
  open: openStructure,
  show: (r) => hold(r._s, r.name, r.size),
  clear: goEmpty,
  dirty: () => false,
  discard() {},
  estimate,
  save: saveTo,
  saved() {},
  saveRows,
  saveNote: () => '',
  keys,
});
const { stage } = shell;

new MutationObserver(() => {
  if (viewer) viewer.syncTheme();
}).observe(root, { attributes: true, attributeFilter: ['data-theme'] });
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  if (viewer) viewer.syncTheme();
});

// ---------- the stage ----------
async function stageReady() {
  const { Viewer } = await loadEngine();
  if (viewer) return;
  viewer = new Viewer(stage, reduce, prepared);
  prepared = null;
  viewer.onUserMove = () => viewPick.set(null);
  syncPads();
}

// ---------- the panels ----------
const chainsSide = shell.sidePanel('chains', 'chains', '链'),
  infoSide = shell.sidePanel('info', 'info', '信息'),
  selectSide = shell.sidePanel('select', 'select', '选择');
let sel = [];
const chainsBtn = document.getElementById('chainsBtn');
let picked = null;
const hiddenChains = new Set();
const shown = { waters: false, hydrogens: false, het: true, backbone: false };

function applyVisibility() {
  if (!model) return;
  model.setHide({ waters: !shown.waters, hydrogens: !shown.hydrogens, het: !shown.het, backbone: shown.backbone });
  viewer.dirty = true;
}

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
    if (!on || !box.offsetParent) {
      pl.style.opacity = 0;
      return;
    }
    if (!seen) {
      pl.style.transition = 'opacity var(--t-1) var(--e-out)';
      seen = true;
    }
    pl.style.opacity = '';
    pl.style.transform = 'translate(' + on.offsetLeft + 'px, ' + on.offsetTop + 'px)';
    pl.style.width = on.offsetWidth + 'px';
    pl.style.height = on.offsetHeight + 'px';
  };
  return {
    box,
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
const viewPick = pickGroup(
  [
    ['iso', '透视图'],
    ['front', '正视图'],
    ['side', '侧视图'],
    ['top', '顶视图'],
  ],
  'view',
  (k) => {
    viewer.setView(k);
    viewPick.set(k);
  }
);
const modePick = pickGroup(
  [
    ['original', '元素色'],
    ['clay', '素模（白模）'],
    ['wire', '线框模式'],
  ],
  'mode',
  (k) => {
    viewer.setMode(k);
    modePick.set(k);
  }
);
const pill = el('div', 'pill m-dock'),
  pillRow = el('div', 'pill-row'),
  sep = el('i', 'sep');
pillRow.append(
  viewPick.box,
  sep,
  modePick.box,
  barBtn('framesBtn', 'home', '回到全貌 · R', () => viewer.setView('iso'))
);

// the trajectory: a row that rises while one is paired, the way 3D's animation row does
const trajRow = el('div', 'pill-row m-row'),
  trajRange = document.createElement('input'),
  trajCount = el('span', 'm-num dyn', '0 / 0'),
  playBtn = barBtn('trajPlay', 'play', '播放轨迹 · 空格', () => togglePlay());
trajRange.type = 'range';
trajRange.id = 'trajRange';
trajRange.className = 'm-range';
trajRange.min = '0';
trajRange.max = '0';
trajRange.value = '0';
trajRange.setAttribute('aria-label', '轨迹帧');
trajRange.addEventListener('input', () => {
  stopPlay();
  applyFrame(+trajRange.value);
});
playBtn.setAttribute('aria-pressed', 'false');
trajRow.append(playBtn, trajRange, trajCount);
trajRow.hidden = true;
pill.append(trajRow, pillRow);
shell.place(pill);
shell.translates(pill);

const panelW = () => (chainsSide.classList.contains('on') || infoSide.classList.contains('on') ? 288 : 0);
function syncPads() {
  if (viewer) viewer.setPad(panelW(), trajRow.hidden ? 0 : 48);
}

// ---------- the chains ----------
function chainRows(body) {
  const list = el('div', 'part-list'),
    pl = el('i', 'list-pl');
  list.appendChild(pl);
  const all = el('button', 'part-row', '');
  all.type = 'button';
  all.id = 'chain-all';
  all.dataset.k = '';
  all.append(el('span', 'part-n', '显示全部'));
  list.appendChild(all);
  const rows = [];
  for (const c of model.meta.chains) {
    const b = el('button', 'part-row', '');
    b.type = 'button';
    b.dataset.k = c.id;
    b.append(el('span', 'part-n', (c.id || '—') + '  ·  ' + T('{n} 个原子', { n: grouped(c.atoms) })));
    const eye = el('i', 'part-a part-eye');
    eye.innerHTML = icon(hiddenChains.has(c.id) ? 'eyeOff' : 'eye');
    eye.dataset.tip = hiddenChains.has(c.id) ? '显示该链' : '隐藏该链';
    eye.addEventListener('click', (e) => {
      e.stopPropagation();
      sound();
      const hide = !hiddenChains.has(c.id);
      if (hide) hiddenChains.add(c.id);
      else hiddenChains.delete(c.id);
      model.showChain(c.id, !hide);
      viewer.dirty = true;
      eye.innerHTML = icon(hide ? 'eyeOff' : 'eye');
      eye.dataset.tip = hide ? '显示该链' : '隐藏该链';
      b.classList.toggle('off', hide);
      fillInfo();
    });
    b.appendChild(eye);
    b.classList.toggle('off', hiddenChains.has(c.id));
    list.appendChild(b);
    rows.push(b);
  }
  all.addEventListener('click', () => {
    hiddenChains.clear();
    sel = [];
    model.showAll();
    if (infoSide.classList.contains('on')) fill(infoSide, 'info');
    fill(chainsSide, 'chains');
  });
  const pickRow = (k) => {
    picked = k || null;
    model.selectChain(picked);
    rows.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.k === picked)));
    all.setAttribute('aria-pressed', String(!picked));
    const on = picked ? rows.find((b) => b.dataset.k === picked) : all;
    if (on && pl) {
      pl.style.opacity = '1';
      pl.style.transform = 'translateY(' + on.offsetTop + 'px)';
      pl.style.height = on.offsetHeight + 'px';
    } else pl.style.opacity = '0';
  };
  list.addEventListener('click', (e) => {
    const b = e.target.closest('.part-row');
    if (!b) return;
    sound();
    pickRow(b.dataset.k);
  });
  body.appendChild(list);
  requestAnimationFrame(() => pickRow(picked));
}

// ---------- the selection ----------
function numField(label, value, step = '1') {
  const wrap = el('label', 'm-field');
  const input = document.createElement('input');
  input.type = 'number';
  input.step = step;
  input.value = value;
  wrap.append(el('span', 'm-fl', label), input);
  return { wrap, input };
}
function act(label, run, primary) {
  const b = el('button', 'm-btn' + (primary ? ' m-btn-p' : ''), '');
  b.type = 'button';
  b.textContent = label;
  b.addEventListener('click', () => {
    sound();
    run();
  });
  return b;
}
function selectPanel(body) {
  const chain = numField('链', '', '1');
  chain.input.type = 'text';
  chain.input.placeholder = '全部';
  chain.input.size = 6;
  const from = numField('残基', '1'),
    to = numField('到', String(Math.max(1, model.meta.residues)));
  const row1 = el('div', 'm-frow');
  row1.append(chain.wrap, from.wrap, to.wrap);

  const status = el('div', 'm-status', '');
  const apply = () => {
    status.textContent = sel.length ? T('已选 {n} 个原子', { n: grouped(sel.length) }) : T('未选择');
  };
  const take = (list) => {
    sel = list;
    model.setSelection(sel);
    viewer.dirty = true;
    apply();
  };

  const pick = act(
    '选中残基',
    () => {
      const c = chain.input.value.trim();
      const a = parseInt(from.input.value, 10) || 1;
      const b = parseInt(to.input.value, 10) || a;
      take(model.selectResidues(c || null, a, b));
    },
    true
  );

  const grow = act('扩展选择', () => {
    if (!sel.length) return shell.say(T('先选中一些原子，再按距离扩展。'));
    take(model.selectAround(sel, parseFloat(growDist.input.value) || 5));
  });
  const growDist = numField('距离 Å', '5', '0.5');
  const row2 = el('div', 'm-frow');
  row2.append(growDist.wrap, grow);

  const row3 = el('div', 'm-frow');
  row3.append(
    act('隐藏选中', () => {
      if (!sel.length) return shell.say(T('还没有选中任何原子。'));
      model.hideSelection(sel);
      viewer.dirty = true;
      apply();
    }),
    act('只看选中', () => {
      if (!sel.length) return shell.say(T('还没有选中任何原子。'));
      model.showOnly(sel);
      viewer.dirty = true;
      apply();
    })
  );
  const row4 = el('div', 'm-frow');
  row4.append(
    act('清除选择', () => {
      take([]);
    })
  );

  body.append(
    el('p', 'm-hint', T('按链和残基号选，或围绕已选原子按距离扩展。')),
    row1,
    pick,
    growDist.wrap,
    row2,
    row3,
    row4,
    status
  );
  apply();
}

// ---------- the facts ----------
function panelInfo(body) {
  const m = model.meta,
    dl = el('dl', 'info-list'),
    row = (k, v) => {
      if (v == null || v === '') return;
      const d = el('div');
      d.append(el('dt', 'dyn', T(k)), el('dd', 'dyn', v));
      dl.appendChild(d);
    };
  row('格式', m.format);
  if (m.title) row('标题', m.title.length > 90 ? m.title.slice(0, 90) + '…' : m.title);
  row('原子数', grouped(model.stats().atoms));
  row('残基', grouped(m.residues));
  row('链数', String(m.chains.length));
  if (m.models > 1 && !traj) row('模型数', T('{n} 个', { n: m.models }));
  if (traj) {
    row('帧数', grouped(traj.frames));
    row('轨迹格式', traj.format);
  }
  if (m.waters) row('水分子', grouped(m.waters));
  if (m.resolution != null) row('分辨率', m.resolution.toFixed(2) + ' Å');
  if (m.ss.helix || m.ss.sheet) row('二级结构', T('{h} 段螺旋 · {s} 段折叠', { h: m.ss.helix, s: m.ss.sheet }));
  row(
    '边界尺寸',
    ((model.box.max.x - model.box.min.x) | 0)
      + ' × '
      + ((model.box.max.y - model.box.min.y) | 0)
      + ' × '
      + ((model.box.max.z - model.box.min.z) | 0)
      + ' Å'
  );
  if (m.cell) row('晶胞', m.cell);
  row('文件大小', money(fileSize));
  const c = model.counts();
  row('可见原子', grouped(c.shown) + ' / ' + grouped(c.atoms));
  body.appendChild(dl);

  const vis = el('div');
  vis.append(
    toggleRow({
      id: 'showWaters',
      label: '水分子',
      get: () => shown.waters,
      toggle: () => {
        shown.waters = !shown.waters;
        applyVisibility();
        fillInfo();
      },
    }),
    toggleRow({
      id: 'showH',
      label: '氢原子',
      get: () => shown.hydrogens,
      toggle: () => {
        shown.hydrogens = !shown.hydrogens;
        applyVisibility();
        fillInfo();
      },
    }),
    toggleRow({
      id: 'showHet',
      label: '配体',
      get: () => shown.het,
      toggle: () => {
        shown.het = !shown.het;
        applyVisibility();
        fillInfo();
      },
    }),
    toggleRow({
      id: 'backboneOnly',
      label: '仅主链',
      get: () => shown.backbone,
      toggle: () => {
        shown.backbone = !shown.backbone;
        applyVisibility();
        fillInfo();
      },
    })
  );
  body.appendChild(vis);

  const scheme = el('div'),
    styleG = pickGroup(
      [
        ['ball', '球棍'],
        ['space', '空间填充'],
        ['cartoon', '卡通'],
      ],
      'style',
      (k) => {
        if (k === 'cartoon' && traj) {
          sound();
          shell.say(T('轨迹播放时请用球棍或空间填充。'));
          return;
        }
        model.setRepresentation(k);
        styleG.set(k);
      }
    );
  scheme.append(el('span', 'side-label dyn', T('表示方式')), styleG.box);
  const schemeG = pickGroup(
    [
      ['element', '元素'],
      ['chain', '链'],
      ['bfactor', '温度因子'],
    ],
    'scheme',
    (k) => {
      model.setScheme(k);
      model.selectChain(picked);
      schemeG.set(k);
    }
  );
  scheme.append(el('span', 'side-label dyn', T('着色')), schemeG.box);
  body.appendChild(scheme);
  styleG.set('ball');
  schemeG.set('element');
  requestAnimationFrame(() => {
    styleG.place();
    schemeG.place();
  });
}

function fill(side, kind) {
  side.textContent = '';
  const body = el('div', 'side-body');
  side.append(el('h3', 'dyn', T(kind === 'chains' ? '链' : kind === 'select' ? '选择' : '信息')), body);
  if (kind === 'chains') chainRows(body);
  else if (kind === 'select') selectPanel(body);
  else panelInfo(body);
}
function fillInfo() {
  if (!infoSide.classList.contains('on')) return;
  const y = infoSide.scrollTop;
  fill(infoSide, 'info');
  infoSide.scrollTop = y;
}
for (const [side, kind] of [
  [chainsSide, 'chains'],
  [infoSide, 'info'],
  [selectSide, 'select'],
]) {
  let was = false;
  new MutationObserver(() => {
    const on = side.classList.contains('on');
    if (on === was) return;
    was = on;
    if (on && opened) fill(side, kind);
    shell.closePop();
    syncPads();
  }).observe(side, { attributes: true, attributeFilter: ['class'] });
}

// ---------- opening ----------
async function openStructure(path) {
  if (isTraj(path)) return openTrajectory(path);
  const seq = ++openSeq,
    name = baseName(path);
  let buf;
  try {
    buf = await own.readStructure(path);
  } catch (e) {
    return { status: ['missing', 'refused'].includes(String(e)) ? String(e) : 'damaged' };
  }
  const bytes = new Uint8Array(buf);
  let s;
  try {
    await stageReady();
    s = await P.readStructure(bytes, name);
  } catch (e) {
    if (P && e instanceof P.Empty) return { status: 'empty' };
    console.error(e);
    return { status: 'damaged' };
  }
  if (seq !== openSeq) return { status: 'abandoned' };
  const r = await own.adoptStructure(path);
  return Object.assign({}, r, { kind: 'pdb', _s: s, _bytes: bytes });
}

// ---------- a trajectory, paired with the structure that is open ----------
const FPS = 12;
function trajWords(code) {
  if (code === 'count') return '轨迹的原子数与结构不一致，请用与轨迹配套的 PDB 文件。';
  if (code === 'netcdf') return '暂不支持 NetCDF 轨迹；AMBER 可另存为文本 .trj 后再打开。';
  if (code === 'large') return '轨迹超过 600 MB，暂不支持一次读入。';
  if (code === 'empty') return '轨迹里没有帧。';
  return '无法识别的轨迹格式。';
}

async function openTrajectory(path) {
  if (!opened || !model) return { status: 'needStructure' };
  let buf;
  try {
    buf = await own.readStructure(path);
  } catch (e) {
    return { status: ['missing', 'refused'].includes(String(e)) ? String(e) : 'damaged' };
  }
  await stageReady();
  try {
    const t = TJ.readTrajectory(new Uint8Array(buf), baseName(path), model.all.length);
    attachTraj(t);
    shell.say(T('轨迹已载入：共 {n} 帧。', { n: grouped(t.frames) }));
  } catch (e) {
    shell.say(T(trajWords(e && e.code)));
  }
  // the window stays on the structure: a trajectory is not a document of its own
  return { status: 'abandoned' };
}

function attachTraj(t) {
  stopPlay();
  traj = t;
  frame = 0;
  if (model.stats().atoms && t.natoms !== model.all.length) return;
  model.setRepresentation('ball');
  trajRow.hidden = false;
  trajRange.max = String(Math.max(0, t.frames - 1));
  trajRange.value = '0';
  applyFrame(0);
  syncPads();
}

function applyFrame(i) {
  if (!traj || !model) return;
  frame = Math.max(0, Math.min(traj.frames - 1, i | 0));
  if (!model.setPositions(traj.coords(frame))) return;
  trajRange.value = String(frame);
  trajCount.textContent = frame + 1 + ' / ' + traj.frames;
  viewer.dirty = true;
}

function stopPlay() {
  playing = false;
  if (playTimer) cancelAnimationFrame(playTimer);
  playTimer = 0;
  playBtn.setAttribute('aria-pressed', 'false');
}

function startPlay() {
  if (!traj) return;
  playing = true;
  playBtn.setAttribute('aria-pressed', 'true');
  let last = performance.now();
  const tick = (now) => {
    if (!playing) return;
    if (now - last >= 1000 / FPS) {
      last = now;
      applyFrame((frame + 1) % traj.frames);
    }
    playTimer = requestAnimationFrame(tick);
  };
  playTimer = requestAnimationFrame(tick);
}

function togglePlay() {
  if (!traj) return;
  sound();
  if (playing) stopPlay();
  else startPlay();
}
function hold(s, name, size) {
  shell.closePop();
  stopPlay();
  traj = null;
  trajRow.hidden = true;
  trajRange.max = '0';
  trajRange.value = '0';
  trajCount.textContent = '0 / 0';
  picked = null;
  hiddenChains.clear();
  sel = [];
  shown.waters = shown.hydrogens = false;
  shown.het = true;
  shown.backbone = false;
  model = s;
  fileSize = size;
  opened = true;
  viewer.setModel(s.root, [], false);
  viewer.mode = 'original';
  viewer.ground.visible = true;
  viewPick.set('iso');
  modePick.set('original');
  chainsBtn.hidden = s.meta.chains.length < 2;
  if (chainsSide.classList.contains('on')) fill(chainsSide, 'chains');
  fillInfo();
  syncPads();
  if (s.traj) attachTraj(s.traj);
  if (!reduce) viewer.renderer.domElement.animate([{ opacity: 0 }, { opacity: 1 }], MOVE);
}
function goEmpty() {
  shell.closePop();
  stopPlay();
  traj = null;
  trajRow.hidden = true;
  opened = false;
  if (viewer) viewer.clear();
  model = null;
  picked = null;
  syncPads();
}

function keys(e) {
  const mod = e.ctrlKey || e.metaKey || e.altKey,
    k = e.key,
    a = document.activeElement,
    typing = /INPUT|TEXTAREA/.test(a.tagName) && a.type !== 'range';
  if (!opened || typing || mod) return;
  if (document.querySelector('.dlg.on, .set.on, .ask-wrap.on')) return;
  if (k === 'r' || k === 'R') {
    sound();
    viewer.setView('iso');
    viewPick.set('iso');
    return;
  }
  if (k === ' ' && traj) {
    e.preventDefault();
    togglePlay();
  }
}

// ---------- saving a picture ----------
let sharpKey = '1080',
  transparentOn = true;
async function bytesFor(fmt) {
  if (fmt !== 'png') throw new Error('format');
  const { blob } = await viewer.snapshot(+sharpKey, transparentOn);
  return new Uint8Array(await blob.arrayBuffer());
}
async function estimate(fmt) {
  if (!model || fmt !== 'png') return null;
  const w = (+sharpKey * stage.clientWidth) / Math.max(1, stage.clientHeight);
  return Math.round(w * +sharpKey * (transparentOn ? 0.18 : 0.3));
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
  return own.savePicture(path, bytes, true);
}

// ---------- language ----------
shell.onLang(() => {
  [viewPick, modePick].forEach((g) => g.place());
  if (opened) {
    if (chainsSide.classList.contains('on')) fill(chainsSide, 'chains');
    fillInfo();
    viewer.dirty = true;
  }
});
if (document.fonts && document.fonts.ready)
  document.fonts.ready.then(() => {
    [viewPick, modePick].forEach((g) => g.place());
  });

Object.defineProperties(
  shell.test,
  Object.getOwnPropertyDescriptors({
    get viewer() {
      return viewer;
    },
    get model() {
      return model;
    },
    stageReady,
    facts: () => (model ? Object.assign({}, model.meta, model.stats()) : null),
  })
);
shell.begin();

const warm = () =>
  loadEngine()
    .then((v) => {
      if (!viewer && !prepared) prepared = v.prepare();
    })
    .catch(() => {});
const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 200));
new MutationObserver((_, mo) => {
  if (root.dataset.ready !== '1') return;
  mo.disconnect();
  idle(() => warm(), { timeout: 2000 });
}).observe(root, { attributes: true, attributeFilter: ['data-ready'] });
