// DotAny PDF: the page of the program. The top bar, file menu, settings, save card, close prompt, notice row, empty
// window and drop sheet come from shared/web; the pages, the tools on the left, the dock, the panels' insides, find, the
// contents and the pages view are written here. PDF.js reads and draws the pages; the Rust side (src-tauri/src/save.rs)
// writes the file.
import { createShell, morph } from '@dotany/web/shell.js';
import { el, root, reduce, icon, sound, EASE, store } from '@dotany/web/shared.js';
import { T, size as sizeText, lang } from '@dotany/web/i18n.js';
import { inkfall } from '@dotany/web/inkfall-input.js';
import { openLink as askLink } from '@dotany/web/link-ask.js';
import { slider as familySlider, toggleRow } from '@dotany/web/parts.js';
import { dockSheet, closeSheets } from '@dotany/web/dock-sheet.js';
import { colourState, customColour, swatchRow } from '@dotany/web/colour-picker.js';
import { pixelHex } from '@dotany/web/colour.js';
import { fileSrc, on as hear, printWindow } from '@dotany/web/backend.js';
import { LUCIDE } from './icons.js';
import * as own from './backend.js';
import { isWebAddress } from './links.js';
import { around, fold, matchesIn, wordsOf } from './find.js';
import { LAYOUTS, rowAt, rowStep, rowsWidth } from './spread.js';
import { linesOf, paragraphs } from './paragraphs.js';
import { pictureBoxes } from './pictures.js';
import { acrossOf, cornersOf, isLine, lineOn, strengthOf, THIN, within } from './highlight.js';
import { marksIn } from './saved-marks.js';
import { scrollBar } from './scroll-bar.js';
import { pagePicker } from './page-pick.js';
import { drawn as boxDrawn, gripCursor, gripOf, onBox, pulled } from './boxes.js';
import { keptNumbers, numberAt, numberWords, PLACES, SIZES as NUMBER_SIZES } from './numbers.js';
import { sure } from './ask.js';
import { INK, redactFill, paintRedact, keptColour, captureRect, captureScale, canvasSpot } from './region.js';
import {
  normalize,
  headsOf,
  subtreeEnd,
  indent,
  outdent,
  moveTo,
  removeAll,
  renamed,
  placeOf,
  insertAt as insertBookmark,
  titleOf,
  outlineKey,
  treeOf,
  destAt,
  destY,
  hasKids,
  shownOf,
  ancestorsOf,
  revealed,
  shutIn,
  shownFor,
  placeAfter,
  withOpen,
  shutFrom,
} from './bookmarks.js';
import {
  pageEdit,
  pageEditDone,
  pageMarkdown,
  outlineTree,
  fieldsOf,
  replaceIn,
  insertAt,
  compressKey,
  fillValue,
} from './jobs.js';
import { JobError, pagesOf } from '@dotany/web/job.js';
import {
  begin as inkBegin,
  follow as inkFollow,
  finish as inkFinish,
  outline as inkOutline,
  closedPath,
  pressureOf,
  touches as inkTouches,
} from './ink.js';
import * as pdfjs from 'pdfjs-dist/build/pdf.mjs';
import { modKey, os, yRedoes, macEdge, keyLabel } from '@dotany/web/keys.js';
import { mac, pinch, rescueScroll } from '@dotany/web/gestures.js';

// PDF.js reads in a thread of its own: the worker built beside this page (scripts/build.mjs), with the HTJ2K guard in it
pdfjs.GlobalWorkerOptions.workerSrc = new URL('./pdf.worker.js', import.meta.url).href;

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
const FORMATS = {
  pdf: { ext: '.pdf', label: 'PDF' },
  docx: { ext: '.docx', label: 'Word' },
  png: { ext: '.png', label: 'PNG' },
  jpg: { ext: '.jpg', label: 'JPG' },
};

// words with a number in them, said in the window's language
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const MOVE = { duration: 240, easing: EASE },
  GROW = { duration: 420, easing: EASE };
const money = (b) => sizeText(b, { gb: true });

// ---------- what's open ----------
let pages = [],
  fileName = '',
  fileSize = 0,
  values = {},
  outline = [],
  meta_ = {},
  opened = false,
  password = null;
let zoom = 1,
  fitted = true,
  nowAt = 0,
  pickedPages = new Set(),
  pagesMode = false;
// how the pages stand while reading (spread.js): one below the other, or two side by side; kept for every file
let layout = LAYOUTS.includes(store.get('dotany-pdf-layout')) ? store.get('dotany-pdf-layout') : 'one';
const rowOfPage = (i) => rowAt(i, pages.length, layout);
// a page's place among the pages, -1 for one that isn't there: pages.indexOf, without a walk through thousands of pages
// for each of thousands of bookmarks. The list is made again when the pages change (every change makes a new array or
// changes how many there are).
let placeOfPage = new Map(),
  placedPages = null;
function indexOfPage(p) {
  if (placedPages !== pages || placeOfPage.size !== pages.length) {
    placedPages = pages;
    placeOfPage = new Map(pages.map((x, i) => [x, i]));
  }
  const i = placeOfPage.get(p);
  return i == null ? -1 : i;
}
// what the file allows (an encrypted file's permissions); everything, for a file without them
const ALL = {
  encrypted: false,
  modify: true,
  copy: true,
  annotate: true,
  fill: true,
  assemble: true,
  print: true,
  print_hq: true,
  writable: true,
  permissions_password: true,
  locked: false,
  limited: false,
};
let rights = ALL;
// a file that has been read but not yet shown: the shell shows it once Rust has adopted the file
let pending = null;
// a job the `dotany` command started this window on (it then never shows), and the open file being taken in (hold)
let jobNow = null,
  holding = null;
// the PDFs and pictures this window holds, by the Rust side's id: 0 is the open file
let docs = new Map();

const shell = createShell({
  fullScreen: true,
  name: 'DotAny PDF',
  icons: LUCIDE,
  words: WORDS,
  notices: () => import('./notices.generated.js'),
  dropTitle: '拖拽 PDF 至此',
  fileKind: 'PDF 文档',
  licences: [['PDF.js', 'PDF 渲染引擎', 'Apache-2.0']],
  formats: FORMATS,
  // the card always opens on PDF, at the size the file has; a snapshot's card is for its PNG alone
  formatOf: () => {
    sizeKey = 'same';
    return captureOut ? 'png' : 'pdf';
  },
  oneFormat: () => !!captureOut,
  saveAsName: () => (captureOut ? captureOut.name : null),
  cantOpen: { damaged: '文件已损坏，或并非有效的 PDF 文档。' },
  failWords: { unreadable: '无法解析该文档的底层结构，未能保存修改。当前编辑仍完整保留在此窗口中。' },
  open: openPdf,
  show() {
    if (pending) {
      const p = pending;
      pending = null;
      holding = hold(p);
    }
  },
  clear: goEmpty,
  // Rename…: where the file was left (kept by its name and size) and a save's first name follow the new name
  renamed: ({ name }) => {
    const was = posKey(),
      at = store.get(was);
    fileName = name;
    if (at != null) {
      store.set(posKey(), at);
      store.set(was, null);
    }
  },
  dirty: () => dirty(),
  discard() {
    savedSnap = history[hAt];
  },
  estimate: (fmt) => estimateFor(fmt),
  saveRows: (box, fmt, again) => drawRows(box, fmt, again),
  passwordFor: (fmt) => lockFor(fmt),
  saveNote: (fmt) => noteFor(fmt),
  save: (path, fmt) => saveTo(path, fmt),
  saved: (r, fmt) => afterSave(r, fmt),
  // Save {Mod+S} writes the file over itself, at the quality it has (Save As is {Mod+Shift+S}); a file that can't be
  // written again goes to Save As
  saveInPlace: { save: () => saveHere(), auto: () => false, whileDirty: true },
  keys: (e) => keyDown(e),
  print: () => printFile(),
  beforeGuard: () => settleTyping(),
  beforeSaveAs: () => settleTyping(),
  // in the page view, dropped PDFs and pictures are added; anything else opens as a file
  drop: (paths) => {
    const add = pagesMode && rights.assemble ? paths.filter((x) => /\.(pdf|jpe?g|png)$/i.test(x)) : [];
    if (add.length) addPaths(add);
    else shell.openFiles(paths);
  },
  dropLabel: () => (pagesMode && rights.assemble ? '松开以添加文件' : '松开以打开文件'),
  // the `dotany` command's jobs (@dotany/web/job.js): the window never shows and nothing asks anything; a file that
  // needs a password gets the job's own (loadPdf)
  job: {
    before(job) {
      jobNow = job;
    },
    // the open file's pages are made after open, and each page's form fields are read as it is made: both are waited for
    async opened() {
      await holding;
      await Promise.all(pages.map((p) => p.fieldsRead && p.fieldsRead.catch(() => {})));
    },
    // what Save As offers a file that may not be copied from: PDF only
    prepare(job, fmt) {
      const key = typeof fmt === 'string' ? fmt : Object.keys(FORMATS).find((k) => FORMATS[k] === fmt);
      if (key !== 'pdf' && !rights.copy) throw new JobError('unsupported', 'the file does not allow copying');
    },
    read: (job, kit) => jobRead(kit),
    info: () => jobInfo(),
    look: (job, kit) => jobLook(kit),
    pages: (job, kit) => jobPages(job, kit),
    merge: (job, kit) => jobMerge(job, kit),
    edit: (job, kit) => jobEdit(job, kit),
  },
});
const { stage, head } = shell;
const say = (text) => shell.say(T(text));
// how tall the top is now: the bar, and the notice row when there is one
new ResizeObserver(() => {
  root.style.setProperty('--chrome-now', shell.chrome.offsetHeight + 'px');
}).observe(shell.chrome);

// ---------- the window: the pages, tools and dock inside the family's stage ----------
const list = el('div', 'pages');
list.id = 'pages';
stage.appendChild(list);
stage.tabIndex = -1;
const countEl = el('span', 'count dyn');
shell.metaEl.prepend(countEl);
const pagesBtn = shell.headButton('pagesBtn', 'grid', '页面编辑'),
  tocBtn = shell.headButton('tocBtn', 'toc', '目录'),
  findBtn = shell.headButton('findBtn', 'search', '查找', '查找 · {Mod+F}'),
  infoBtn = shell.headButton('infoBtn', 'info', '信息');
[tocBtn, findBtn, pagesBtn, infoBtn].forEach((b) => b.setAttribute('aria-pressed', 'false'));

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
const seg = el('div', 'tools'),
  segPill = el('i', 'tool-pl');
seg.setAttribute('role', 'toolbar');
seg.appendChild(segPill);
// the last, where a language's word is long: a shorter one for the rail, which is as wide as its longest
const TOOLS = [
  ['edit', 'edit', '编辑'],
  ['hl', 'highlight', '高亮'],
  ['brush', 'brush', '画笔'],
  ['box', 'box', '矩形', '矩形::工具栏'],
  ['text', 'type', '笔注'],
  ['sign', 'sign', '签名'],
  ['redact', 'redact', '密文涂黑'],
  ['capture', 'capture', '截图'],
  ['number', 'number', '页码', '页码::工具栏'],
];
let tool = '';
const toolBtns = TOOLS.map(([k, ic, label, short = label]) => {
  const b = el('button', 'tool');
  b.type = 'button';
  b.dataset.k = k;
  b.id = 'tool-' + k;
  b.setAttribute('aria-pressed', 'false');
  b.setAttribute('aria-label', label);
  b.dataset.tip = label;
  b.innerHTML = icon(ic) + '<span>' + short + '</span>';
  b.addEventListener('mousedown', (e) => e.preventDefault());
  b.addEventListener('click', () => {
    sound();
    setTool(tool === k ? '' : k);
  });
  seg.appendChild(b);
  return b;
});
const group = (items, cls) => {
  const g = el('div', 'grp ' + (cls || ''));
  g.append(...items);
  return g;
};
const undoBtn = barBtn('undo', 'undo', '撤销 · {Mod+Z}', () => undo()),
  redoBtn = barBtn('redo', 'redo', '重做 · {Mod+Y}', () => redo());
const pageNo = el('button', 'tb pct page-no read-only dyn', '1 / 1');
pageNo.type = 'button';
pageNo.id = 'pageNo';
pageNo.setAttribute('aria-label', '跳转至页码');
pageNo.addEventListener('mousedown', (e) => e.preventDefault());
const pageBox = el('span', 'fi page-in read-only'),
  pageIn = document.createElement('input');
pageIn.type = 'text';
pageIn.id = 'pageIn';
pageIn.inputMode = 'numeric';
pageIn.setAttribute('aria-label', '跳转至页码');
pageBox.appendChild(pageIn);
pageBox.hidden = true;
const pct = el('button', 'tb pct dyn', '100%');
pct.type = 'button';
pct.id = 'zoomFit';
pct.addEventListener('mousedown', (e) => e.preventDefault());
pct.addEventListener('click', () => {
  sound();
  if (fitted) zoomTo(4 / 3);
  else fitNow();
});
const zoomIsle = group(
  [
    barBtn('zoomOut', 'minus', '缩小', () => zoomBy(1 / 1.25)),
    pct,
    barBtn('zoomIn', 'plus', '放大', () => zoomBy(1.25)),
  ],
  'zoom-grp read-only'
);
const layoutBtn = barBtn('pageLayout', 'spread', '页面布局', () =>
  shell.openPop(
    layoutBtn,
    [
      ['one', '单页'],
      ['two', '双页'],
      ['cover', '双页（封面独立）'],
    ].map(([value, text]) => ({ value, label: text, on: value === layout, id: 'layout-' + value })),
    setLayout,
    { up: true }
  )
);
layoutBtn.classList.add('read-only');
layoutBtn.setAttribute('aria-haspopup', 'menu');
// a page on its side is turned here while it is read, or every page at once; the sheet stays for the next turn
const turnBtn = el('button', 'tb read-only');
turnBtn.type = 'button';
turnBtn.id = 'pageTurn';
turnBtn.innerHTML = icon('rotateR');
turnBtn.setAttribute('aria-label', '旋转页面');
turnBtn.dataset.tip = '旋转页面';
turnBtn.addEventListener('mousedown', (e) => e.preventDefault());
const TURNS = [
  ['left', 'rotateL', '左转当前页'],
  ['right', 'rotateR', '右转当前页'],
  null,
  ['all-left', 'rotateL', '左转全部页面'],
  ['all-right', 'rotateR', '右转全部页面'],
];
const pickInfo = el('span', 'pick-info dyn');
const rotL = barBtn('pageRotL', 'rotateL', '向左旋转', () => rotatePicked(-90)),
  rotR = barBtn('pageRotR', 'rotateR', '向右旋转', () => rotatePicked(90)),
  delPages = barBtn('pageDelete', 'trash', '删除', () => deletePicked()),
  extract = barBtn('pageExtract', 'extract', '另存为新文档', () => openExtract());
const addTile = el('div', 'add-tile'),
  addBlank = el('button', 'add-blank'),
  addFile = el('button', 'btn soft add-file dyn', '从文件导入页面');
addBlank.type = 'button';
addBlank.id = 'pageAdd';
addBlank.innerHTML = icon('plus') + '<span class="dyn">插入空白页</span>';
addFile.type = 'button';
addFile.id = 'pageAddFile';
[addBlank, addFile].forEach((b) => b.addEventListener('mousedown', (e) => e.preventDefault()));
addBlank.addEventListener('click', () => {
  sound();
  const last = pages[pages.length - 1];
  insert([makePage({ blank: true, sid: -1 }, last.w, last.h)]);
});
addFile.addEventListener('click', async () => {
  sound();
  addFiles(await own.pickSources(T('PDF 与图像')));
});
addTile.append(addBlank, addFile);
const pagesDone = el('button', 'btn primary', '完成');
pagesDone.type = 'button';
pagesDone.id = 'pagesDone';
pagesDone.addEventListener('mousedown', (e) => e.preventDefault());
pagesDone.addEventListener('click', () => {
  sound();
  leavePages();
});
const named = (b, text) => {
  b.classList.add('has-lab');
  b.appendChild(el('span', 'stack-lab', text));
  return b;
};
[
  [rotL, '左转'],
  [rotR, '右转'],
  [delPages, '删除'],
  [extract, '提取页面'],
].forEach(([b, w]) => named(b, w));
const pagesAll = el('button', 'btn soft', '全选');
pagesAll.type = 'button';
pagesAll.id = 'pagesAll';
pagesAll.addEventListener('mousedown', (e) => e.preventDefault());
pagesAll.addEventListener('click', () => {
  sound();
  pickedPages = pickedPages.size === pages.length ? new Set() : new Set(pages);
  syncPicked();
});
const pagesHead = el('div', 'pages-head pages-only');
pagesHead.append(pickInfo, el('i', 'pages-gap'), pagesAll, pagesDone);
const pill = el('div', 'pill'),
  pillRow = el('div', 'pill-row'),
  sepTools = el('i', 'sep sep-tools');
pillRow.append(
  seg,
  sepTools,
  group([undoBtn, redoBtn]),
  el('i', 'sep read-only'),
  pageNo,
  pageBox,
  el('i', 'sep read-only'),
  zoomIsle,
  el('i', 'sep read-only'),
  turnBtn,
  layoutBtn,
  el('i', 'sep pages-only'),
  group([rotL, rotR, delPages, extract], 'pages-only')
);
pill.append(pagesHead, pillRow);
const navPrev = barBtn('prevPage', 'prev', '上一页', () => turnPage(-1)),
  navNext = barBtn('nextPage', 'next', '下一页', () => turnPage(1));
navPrev.classList.add('pic-nav');
navNext.classList.add('pic-nav');
const dockRow = el('div', 'dock-row');
dockRow.append(navPrev, pill, navNext);
const rail = el('div', 'rail'),
  side = el('aside', 'side right'),
  tocPanel = el('aside', 'side left'),
  hitPanel = el('aside', 'side right hits'),
  ring = el('div', 'ring');
side.id = 'sidePanel';
tocPanel.id = 'tocPanel';
hitPanel.id = 'hitPanel';
const selBar = el('div', 'sel-bar');
selBar.id = 'selBar';
shell.place(rail, tocPanel, side, hitPanel, dockRow, ring, selBar);
const turnSheet = dockSheet({
  id: 'turnSheet',
  btn: turnBtn,
  dock: dockRow,
  options: TURNS.map((t) => t && [t[0], icon(t[1]) + `<span>${t[2]}</span>`]),
  pick: (v) => turnPages(v.startsWith('all') ? pages : [pages[nowAt]], v.endsWith('left') ? -90 : 90),
  tall: true,
});
shell.translates(turnSheet.box);
shell.translates(dockRow, rail);

// ---------- pages: each sits at its own size, and everything on it scales together ----------
const svgNS = 'http://www.w3.org/2000/svg',
  THUMB = 176;
const zFor = (pg) => (pagesMode ? THUMB / (((pg.rot % 360) + 360) % 180 ? pg.h : pg.w) : zoom);
function place(pg, z = zFor(pg)) {
  const r = ((pg.rot % 360) + 360) % 360,
    sw = r % 180 ? pg.h : pg.w,
    sh = r % 180 ? pg.w : pg.h;
  pg.el.style.width = sw * z + 'px';
  pg.el.style.height = sh * z + 'px';
  pg.inner.style.transform = turned(pg, z);
}
function turned(pg, z, rot = pg.rot) {
  const r = ((rot % 360) + 360) % 360,
    [x, y] = r === 0 ? [0, 0] : r === 90 ? [pg.h * z, 0] : r === 180 ? [pg.w * z, pg.h * z] : [0, pg.w * z];
  return `translate(${x}px, ${y}px) rotate(${rot}deg) scale(${z})`;
}
const seenIO = new IntersectionObserver(
  (list_) => {
    list_.forEach((e) => {
      e.target.__pg.seen = e.isIntersecting;
      e.target.classList.toggle('far', !e.isIntersecting);
      if (e.isIntersecting) fieldsNow(e.target.__pg);
    });
    pump();
  },
  { root: stage, rootMargin: '700px' }
);
// src: { doc, n, sid } for a PDF's page, { img, sid } for a picture, { blank } for an empty page; vt is PDF.js's viewport
// transform, the page's own coordinates for the Rust side
function makePage(src, w, h, vt) {
  const pg = {
    src,
    w,
    h,
    vt: vt || [1, 0, 0, -1, 0, h],
    rot: 0,
    marks: [],
    el: el('div', 'pg far'),
    inner: el('div', 'pg-in'),
    canvas: null,
    canvasZ: 0,
    canvasKey: '',
    seen: false,
    tlDone: false,
    fields: [],
    thumbUrl: '',
    thumbKey: '',
    wasZ: 0,
    wasDay: false,
    failed: '',
  };
  pg.el.__pg = pg;
  pg.inner.style.width = w + 'px';
  pg.inner.style.height = h + 'px';
  pg.tl = el('div', 'textLayer');
  pg.tl.style.setProperty('--scale-factor', 1);
  pg.svg = document.createElementNS(svgNS, 'svg');
  pg.svg.setAttribute('class', 'marks');
  pg.svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  // the highlights, in a layer of their own under the other marks: it is blended with the page as a whole (styles.css)
  pg.hls = document.createElementNS(svgNS, 'svg');
  pg.hls.setAttribute('class', 'marks hls');
  pg.hls.setAttribute('viewBox', `0 0 ${w} ${h}`);
  pg.flds = el('div', 'flds');
  pg.no = el('span', 'pg-no');
  pg.inner.append(pg.tl, pg.hls, pg.svg, pg.flds);
  pg.el.append(pg.inner, pg.no);
  seenIO.observe(pg.el);
  // a file opened right after this one ends it: what its fields were is no longer asked for (the document is destroyed)
  if (src.doc) {
    pg.fieldsRead = new Promise((ok, no) => {
      pg.readFields = () => {
        pg.readFields = null;
        return readFields(pg).then(ok, (e) => (pg.gone ? ok() : no(e)));
      };
      pg.skipFields = ok;
    });
    unread.push(pg);
    readOn();
  }
  return pg;
}
// Every page's form fields and links are read, but a few pages at a time, and a page coming into view before its turn:
// asking for thousands at once would keep PDF.js's worker from drawing the page being looked at until all were answered.
const unread = [],
  READING = 4;
let readers = 0;
function readOn() {
  while (readers < READING && unread.length) {
    const pg = unread.shift();
    if (!pg.readFields) continue;
    if (pg.gone) {
      pg.skipFields();
      continue;
    }
    readers++;
    // what went wrong is fieldsRead's to tell
    pg.readFields().finally(() => {
      readers--;
      readOn();
    });
  }
}
function fieldsNow(pg) {
  if (pg.readFields && !pg.gone) pg.readFields();
  return pg.fieldsRead;
}
const nightDim = () => isNight() && dimPaper;
// off unless turned on: a PDF's page is the file's own, shown as it is; dimming it is a reading aid
let dimPaper = store.get('dotany-pdf-dim') === 'on';
const isNight = () => {
  const t = root.dataset.theme;
  return t === 'dark' || (t !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
};
// only one page is drawn at a time, nearest first; the old drawing stays until the new one is ready, so nothing flashes
// a new file starts a new round: a drawing still waiting on the last file's pages never holds up this one's
let pumping = false,
  pumpGen = 0;
const restartPump = () => {
  pumpGen++;
  pumping = false;
};
const needZ = (pg) => Math.min(zFor(pg) * (devicePixelRatio || 1), 4);
const paperKey = () => (nightDim() ? 'dim' : 'day');
// While the zoom moves, a drawing within a tenth of the sharpness asked for stays, so the pages aren't drawn again at
// every step; once it has stopped (settleSoon's moment), a page drawn any less sharp than the screen asks is drawn again,
// or the canvas would be stretched by those few per cent and every edge softened
let settled = true;
function wants(pg) {
  const key = paperKey();
  return (
    pg.failed !== key
    && (!pg.canvas
      || pg.canvasKey !== key
      || pg.canvasOut !== (pg.out || '')
      || pg.canvasZ < needZ(pg) * (settled ? 0.999 : 0.9))
  );
}
// A drawn page holds width × height × 4 bytes of graphics memory (about 34 MB at 150 % on a 200 % screen; on a laptop
// with integrated graphics that is ordinary memory), so only the pages near the view stay drawn: the ones on screen, and
// the nearest of the rest up to KEEP_PX. A page further away gives its canvas back, and PDF.js its pictures and drawing
// list, and its words (see buildText), and keeps a small picture of itself (a few kB) to show for the moment it takes
// to be drawn sharp again.
const KEEP_PX = 16e6,
  THUMB_PX = 280;
const drawn = new Set(),
  thumbed = new Set(),
  texted = new Set();
function nearby() {
  const box = stage.getBoundingClientRect(),
    mid = (box.top + box.bottom) / 2,
    out = [];
  let px = 0;
  pages
    .filter((p) => p.seen)
    .map((p) => {
      const r = p.el.getBoundingClientRect();
      return { p, r, d: Math.max(r.top - mid, mid - r.bottom, 0) };
    })
    .sort((a, b) => a.d - b.d)
    .forEach(({ p, r }) => {
      const z = needZ(p),
        n = p.w * p.h * z * z;
      if ((r.bottom > box.top && r.top < box.bottom) || px + n <= KEEP_PX) {
        out.push(p);
        px += n;
      }
    });
  return out;
}
// The words over a page can be as many elements as it has characters (a scan's recognised text), and building them in the
// middle of a scroll holds the scroll up. Nothing is selected while the pages move: they are built once those stand
// still. Only a page with something found on it doesn't wait, for that is marked by them.
let scrolledAt = -1e9;
const WORDS_WAIT = 140;
const rolling = () => performance.now() - scrolledAt < WORDS_WAIT;
function wordsSoon() {
  scrolledAt = performance.now();
  clearTimeout(wordsSoon.t);
  wordsSoon.t = setTimeout(pump, WORDS_WAIT + 10);
}
async function pump() {
  if (pumping) return;
  pumping = true;
  const gen = pumpGen;
  try {
    while (gen === pumpGen) {
      const near = nearby(),
        keep = new Set(near);
      for (const p of drawn) if (!keep.has(p)) letGo(p);
      // Edit Pages can't select or find words, and a page of a file whose every glyph is its own path (Type3 fonts) has
      // a thousand of them: their words are built only for reading, once the page is drawn
      for (const p of texted) if (pagesMode || (!keep.has(p) && !p.seen)) dropText(p);
      const todo = near.filter(wants),
        words = pagesMode
          ? null
          : near.find((p) => p.canvas && p.src.doc && !p.tlDone && !p.gone && (foundOn.has(p) || !rolling()));
      if (!todo.length && !words) break;
      if (!todo.length) {
        try {
          await buildText(words);
        } catch {
          /* the page stays without words to select, as a damaged one does */
        }
        continue;
      }
      // a page that can't be drawn (a damaged file) is given up on after a while, so the others still are
      try {
        await Promise.race([draw(todo[0]), new Promise((_, no) => setTimeout(() => no(new Error('slow')), 20000))]);
      } catch {
        todo[0].failed = paperKey();
      }
    }
  } finally {
    if (gen === pumpGen) pumping = false;
  }
}
// While paragraphs on a page of a PDF are edited, the page is drawn as the save would write it (previewPage): the
// old words gone with the lines, fills and pictures around them untouched, the new words in their fonts. Asked for a
// moment after the last change; until it comes, the window's own cover and words stand in (drawMarks)
const previewSig = (pg) =>
  JSON.stringify([
    pg.out,
    ...pg.marks
      .filter((m) => m.t === 'edit')
      .map((m) => [m === openMark ? 'open' : blockSig(m), m.ox, m.oy, m.w, m.fonts, m.stroke, m.tc, m.tw]),
  ]);
function previewSoon(pg) {
  clearTimeout(pg.pvT);
  pg.pvT = setTimeout(() => preview(pg), 150);
}
async function preview(pg) {
  if (pg.gone || !pg.src.doc || pg.src.sid < 0 || !pg.src.n || pg.marks.some((m) => m.t === 'redact')) return;
  const sig = previewSig(pg);
  if (sig === pg.pvSig) return;
  pg.pvSig = sig;
  await takeUp(pg);
  const edits = pg.marks.filter((m) => m.t === 'edit'),
    gen = (pg.pvGen = (pg.pvGen || 0) + 1);
  if (!edits.length) return showPreview(pg, null, null);
  const shows = new Map(edits.map((m) => [m, m === openMark ? 'open' : blockSig(m)])),
    marks = edits.map((m) => (m === openMark ? { ...markOut(m), lines: [] } : markOut(m))),
    plan = {
      pages: [
        {
          src: pg.src.sid,
          n: pg.src.n,
          w: pg.w,
          h: pg.h,
          vt: pg.vt,
          rot: 0,
          blank: false,
          marks,
          drop: outOfFile(pg).map((m) => m.saved),
        },
      ],
      fields: [],
      size: 'same',
    };
  try {
    await fontsReady(plan);
    const bytes = await own.previewPage(plan);
    if (gen !== pg.pvGen || pg.gone) return;
    const doc = await pdfjs.getDocument({
      data: new Uint8Array(bytes),
      password: password || undefined,
      isEvalSupported: false,
      enableXfa: false,
      verbosity: 0,
      cMapUrl: new URL('./cmaps/', import.meta.url).href,
      cMapPacked: true,
      standardFontDataUrl: new URL('./standard_fonts/', import.meta.url).href,
      useSystemFonts: false,
      disableFontFace: false,
    }).promise;
    if (gen !== pg.pvGen || pg.gone) return doc.destroy();
    showPreview(pg, doc, shows);
  } catch {
    // the window's own cover and words stay
    pg.pvSig = '';
  }
}
function showPreview(pg, doc, shows) {
  if (pg.pvDoc && pg.pvDoc !== doc) pg.pvDoc.destroy();
  pg.pvDoc = doc;
  pg.pvShows = shows;
  // drawn again, from it; the page as it is drawn now stays until then
  pg.canvasKey = '';
  pump();
}
// The marks this tool saved into the file before are the window's marks again, to change and delete: read before the page
// is first drawn, left out of PDF.js's drawing of it and drawn as marks (drawMarks). Those left as they were stay in the
// file untouched; the save takes out only the ones changed or deleted (planOf). pg.saved: how they came.
// A note this window would draw otherwise than the file does (in a font this computer hasn't got, or on a page turned
// since) is `lent`: PDF.js goes on drawing it until it is changed or deleted, and only then is it left out.
// Leaving annotations out is PDF.js's own way for those being edited over the page; the hash keeps apart its drawings of
// a page made with different ones left out.
const undrawn = new WeakMap();
function leaveOut(doc) {
  let set = undrawn.get(doc);
  if (!set) {
    undrawn.set(doc, (set = new Set()));
    Object.defineProperty(doc.annotationStorage, 'modifiedIds', { get: () => ({ ids: set, hash: [...set].join() }) });
  }
  return set;
}
function takeUp(pg) {
  if (!pg.src.doc) return Promise.resolve();
  return (pg.takenUp ||= (async () => {
    try {
      const page = await pg.src.doc.getPage(pg.src.n),
        vt = page.getViewport({ scale: 1 }).transform,
        found = marksIn(await page.getAnnotations({ intent: 'any' }), vt, HL_HEX),
        marks = found.map((f) => f.mark);
      await Promise.all(marks.filter((m) => m.t === 'text').map(noteAsSaved));
      if (!found.length || pg.gone) return;
      pg.saved = found.map((f) => ({ ...structuredClone(f.mark), id: f.id }));
      pg.marks = [...marks, ...pg.marks];
      // they were there all along: every step of the undo list has them
      for (const s of history) {
        const i = s.order.indexOf(pg);
        if (i >= 0) s.marks[i] = [...structuredClone(marks), ...s.marks[i]];
      }
      drawMarks(pg);
      syncHist();
    } catch {
      // they stay part of the page, as other programs' do
    }
  })());
}
const noteLook = (m) => JSON.stringify([m.x, m.y, m.words, m.size, !!m.bold, m.font || '']);
// A note's font by its name on this computer, and whether the window draws the note as the file does: the same font is
// here, its words come out as wide, and they stand upright on the page
async function noteAsSaved(m) {
  const { box, upright } = m;
  let same = upright;
  delete m.box;
  delete m.upright;
  if (m.font) {
    const bare = (n) => n.replace(/ /g, '').toLowerCase(),
      f = (await systemFonts()).find((f) => bare(f.name) === bare(m.font));
    if (f) m.font = f.name;
    else same = false;
  }
  if (same) {
    await document.fonts.load(`${m.bold ? 700 : 400} ${m.size}px ${noteFace(m)}`, m.words).catch(() => {});
    // the file's box is a point wider than the words (save.rs)
    same = Math.abs(boxOf(m).w + 1 - box.w) < 1 + box.w * 0.04;
  }
  if (!same) m.lent = { ...box, look: noteLook(m) };
}
const asSaved = (pg, m) =>
  !!m.saved
  && !!pg.saved?.some(
    (s) =>
      s.saved === m.saved
      && s.color === m.color
      && (m.t !== 'text' || noteLook(s) === noteLook(m))
      && (m.t !== 'box' || ['x', 'y', 'w', 'h', 'size', 'stroke', 'fill'].every((k) => s[k] === m[k]))
      // a stroke is only ever moved whole: its first point says where it is
      && (m.t !== 'brush' || (s.pts[0] === m.pts[0] && s.pts[1] === m.pts[1]))
  );
// still drawn by PDF.js, as part of the page
const inFile = (pg, m) => !!m.lent && m !== editing && asSaved(pg, m);
// the names of the saved marks that aren't: the window draws those itself, or they are gone
function outOfFile(pg) {
  const lent = new Set(pg.marks.filter((m) => inFile(pg, m)).map((m) => m.saved));
  return (pg.saved || []).filter((s) => !lent.has(s.saved));
}
/** Tells PDF.js which of a page's saved marks to leave out now. True when that changed what it is to draw. */
function syncLeftOut(pg) {
  if (!pg.saved) return false;
  const ids = outOfFile(pg).map((s) => s.id),
    now = ids.join();
  if (now === (pg.out || '')) return false;
  pg.out = now;
  const set = leaveOut(pg.src.doc);
  pg.saved.forEach((s) => set.delete(s.id));
  ids.forEach((id) => set.add(id));
  return true;
}
async function draw(pg) {
  const z = needZ(pg),
    key = paperKey(),
    c = el('canvas', 'pg-c');
  let pv = null,
    out = '';
  pg.drawingShows = null;
  c.width = Math.max(1, Math.round(pg.w * z));
  c.height = Math.max(1, Math.round(pg.h * z));
  if (pg.src.blank) {
    const g = c.getContext('2d');
    g.fillStyle = key === 'dim' ? '#232323' : '#FFFFFF';
    g.fillRect(0, 0, c.width, c.height);
  } else if (pg.src.img) {
    const g = c.getContext('2d');
    g.drawImage(pg.src.img, 0, 0, c.width, c.height);
  } else {
    await takeUp(pg);
    pv = pg.pvDoc;
    out = pg.out || '';
    const shows = pg.pvShows,
      page = await (pv ? pv.getPage(1) : pg.src.doc.getPage(pg.src.n)),
      vp = page.getViewport({ scale: z });
    pg.drawingShows = pv ? shows : null;
    // annotations are drawn with the page (highlights and notes other programs made); form fields are the window's own
    await page.render({
      canvasContext: c.getContext('2d'),
      viewport: vp,
      annotationMode: pdfjs.AnnotationMode.ENABLE_FORMS,
      // PDF.js gives the page these colours through the canvas's filter, which WebKit's canvas doesn't have: on the
      // Mac the page is drawn as it is and given the same colours afterwards (nightPaper)
      pageColors: key === 'dim' && !mac ? NIGHT_PAPER : null,
    }).promise;
    if (key === 'dim' && mac) nightPaper(c);
  }
  // another file was opened while this page was being drawn: its drawing is dropped, the page and its file are gone
  if (pg.gone) {
    c.width = c.height = 0;
    return;
  }
  // the fade is for a page seen for the first time; one coming back over its small picture just sharpens
  const first = !pg.canvas && !pg.inner.style.backgroundImage;
  if (pg.canvas) {
    const old = pg.canvas;
    old.replaceWith(c);
    old.width = old.height = 0;
  } else pg.inner.prepend(c);
  pg.canvas = c;
  pg.canvasZ = z;
  pg.canvasKey = pg.drawnKey = key;
  pg.canvasPv = pv;
  pg.canvasOut = out;
  // a sharp layer drawn from other colours or from the words before an edit would cover this drawing with old ones
  if (pg.detail && (pg.detail.key !== key || pg.detail.pv !== pv || pg.detail.out !== out)) dropDetail(pg);
  sharpenSoon();
  // what of the edits this drawing shows, so drawMarks lays nothing over them
  if ((pg.shown || null) !== (pg.drawingShows || null)) {
    pg.shown = pg.drawingShows || null;
    drawMarks(pg);
  }
  pg.failed = '';
  drawn.add(pg);
  standIn(pg);
  if (first && !reduce) c.animate([{ opacity: 0 }, { opacity: 1 }], MOVE);
}
// ---------- the sharp layer: zoomed in past what a page's canvas holds, the part on screen is drawn at full sharpness
// A page's canvas stops at needZ's 4 device pixels per point (an A4 page is then about 32 MB; at the largest zoom on a
// 200 % screen it would be about 300 MB, and past WebKit's largest canvas), so further in it would only be stretched. A
// second canvas over it holds just the part of the page on screen, a tenth more around it, drawn at the sharpness the
// screen shows, a moment after scrolling and zooming stop; until it is ready, the page's canvas shows. It lives inside
// .pg-in, placed in the page's own coordinates, so it turns and zooms with the page. Its memory follows the size of the
// window, not the zoom; DETAIL_PX caps it (a 5K screen at 200 % is about 15 million pixels).
const DETAIL_PX = 24e6;
const details = new Set();
let detailT = 0,
  detailGen = 0,
  detailTask = null;
function sharpenSoon() {
  clearTimeout(detailT);
  detailT = setTimeout(sharpen, 160);
}
function dropDetail(pg) {
  const d = pg.detail;
  if (!d) return;
  d.c.width = d.c.height = 0;
  d.c.remove();
  pg.detail = null;
  details.delete(pg);
}
// the part of the page inside the view, in the page's coordinates, with `more` of its size added on each side
function onScreen(pg, more) {
  const s = stage.getBoundingClientRect(),
    r = pg.el.getBoundingClientRect(),
    l = Math.max(s.left, r.left),
    t = Math.max(s.top, r.top),
    rt = Math.min(s.left + stage.clientWidth, r.right),
    b = Math.min(s.top + stage.clientHeight, r.bottom);
  if (rt <= l || b <= t) return null;
  const q = [
      [l, t],
      [rt, t],
      [l, b],
      [rt, b],
    ].map(([x, y]) => toPage(pg, x, y)),
    xs = q.map((p) => p.x),
    ys = q.map((p) => p.y),
    mx = (Math.max(...xs) - Math.min(...xs)) * more,
    my = (Math.max(...ys) - Math.min(...ys)) * more,
    a = {
      x0: Math.max(0, Math.min(...xs) - mx),
      y0: Math.max(0, Math.min(...ys) - my),
      x1: Math.min(pg.w, Math.max(...xs) + mx),
      y1: Math.min(pg.h, Math.max(...ys) + my),
    };
  return a.x1 > a.x0 && a.y1 > a.y0 ? a : null;
}
async function sharpen() {
  const gen = ++detailGen;
  if (detailTask) detailTask.cancel();
  detailTask = null;
  const want = [];
  if (!pagesMode)
    for (const p of pages) {
      // a page of a PDF only: a picture added as a page is no sharper than its own pixels
      if (!p.seen || !p.canvas || !p.src.doc || p.canvasKey !== paperKey()) continue;
      const s = zFor(p) * (devicePixelRatio || 1);
      if (s <= needZ(p) * 1.001) continue;
      const view = onScreen(p, 0);
      if (view) want.push({ p, s, view });
    }
  for (const p of [...details]) if (!want.some((w) => w.p === p)) dropDetail(p);
  for (const { p, s, view } of want) {
    const d = p.detail;
    if (
      d
      && d.s === s
      && d.key === p.canvasKey
      && d.pv === p.canvasPv
      && d.out === p.canvasOut
      && d.x0 <= view.x0
      && d.y0 <= view.y0
      && d.x1 >= view.x1
      && d.y1 >= view.y1
    )
      continue;
    let a = onScreen(p, 0.1);
    if ((a.x1 - a.x0) * (a.y1 - a.y0) * s * s > DETAIL_PX) a = view;
    try {
      await drawDetail(p, s, a, gen);
    } catch {
      // cancelled by a newer scroll or zoom, or the page couldn't be drawn: its own canvas stays, stretched
    }
    if (gen !== detailGen) return;
  }
}
async function drawDetail(pg, s, a, gen) {
  const key = pg.canvasKey,
    pv = pg.canvasPv,
    out = pg.canvasOut,
    x = Math.floor(a.x0 * s),
    y = Math.floor(a.y0 * s),
    c = el('canvas', 'pg-c pg-d');
  c.width = Math.max(1, Math.ceil(a.x1 * s) - x);
  c.height = Math.max(1, Math.ceil(a.y1 * s) - y);
  const ok = () =>
    gen === detailGen && !pg.gone && pg.canvas && pg.canvasKey === key && pg.canvasPv === pv && pg.canvasOut === out;
  try {
    const page = await (pv ? pv.getPage(1) : pg.src.doc.getPage(pg.src.n));
    if (!ok()) throw new Error('stale');
    // the whole page's viewport at this sharpness, moved so the part wanted starts at the canvas's corner
    detailTask = page.render({
      canvasContext: c.getContext('2d'),
      viewport: page.getViewport({ scale: s }),
      transform: [1, 0, 0, 1, -x, -y],
      annotationMode: pdfjs.AnnotationMode.ENABLE_FORMS,
      pageColors: key === 'dim' && !mac ? NIGHT_PAPER : null,
    });
    await detailTask.promise;
    if (!ok()) throw new Error('stale');
  } catch (e) {
    c.width = c.height = 0;
    throw e;
  }
  if (key === 'dim' && mac) nightPaper(c);
  Object.assign(c.style, {
    left: x / s + 'px',
    top: y / s + 'px',
    width: c.width / s + 'px',
    height: c.height / s + 'px',
  });
  const old = pg.detail;
  if (old) {
    old.c.replaceWith(c);
    old.c.width = old.c.height = 0;
  } else pg.canvas.after(c);
  pg.detail = { c, s, key, pv, out, x0: x / s, y0: y / s, x1: (x + c.width) / s, y1: (y + c.height) / s };
  details.add(pg);
}
const NIGHT_PAPER = { background: '#232323', foreground: '#E6E6E6' };
// PDF.js's page colours (DOMFilterFactory.addHCMFilter, as the browser's filter tables run it), worked on the pixels for
// WebKit: each colour to its linear light, to grey (Rec. 709), and to one of six steps from the words' colour to the paper's
let nightSteps = null;
function nightPaper(c) {
  if (!nightSteps) {
    const hex = (s) => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16)),
      fg = hex(NIGHT_PAPER.foreground),
      bg = hex(NIGHT_PAPER.background),
      lin = new Float64Array(256),
      step = new Uint8Array(256 * 3);
    for (let i = 0; i < 256; i++) {
      const x = i / 255;
      lin[i] = Math.trunc(255 * (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
      const k = Math.min(Math.floor((i * 6) / 255), 5);
      for (let j = 0; j < 3; j++) step[i * 3 + j] = Math.round(fg[j] + (k / 5) * (bg[j] - fg[j]));
    }
    nightSteps = { lin, step };
  }
  const { lin, step } = nightSteps,
    g = c.getContext('2d'),
    im = g.getImageData(0, 0, c.width, c.height),
    d = im.data;
  for (let i = 0; i < d.length; i += 4) {
    const s = Math.min(255, Math.round(0.2126 * lin[d[i]] + 0.7152 * lin[d[i + 1]] + 0.0722 * lin[d[i + 2]])) * 3;
    d[i] = step[s];
    d[i + 1] = step[s + 1];
    d[i + 2] = step[s + 2];
  }
  g.putImageData(im, 0, 0);
}
// a page far from the view: its small picture is kept, its canvas shrunk to nothing so the graphics memory goes at once
function letGo(pg) {
  drawn.delete(pg);
  dropDetail(pg);
  const c = pg.canvas;
  if (!c) return;
  // what it was drawn in: canvasKey is wiped when the paper's colours change, to ask for a new drawing
  if (!pg.thumbUrl || pg.thumbKey !== pg.drawnKey || pg.thumbOut !== pg.canvasOut) {
    pg.thumbOut = pg.canvasOut;
    keepThumb(pg, c, pg.drawnKey);
  }
  pg.wasZ = pg.canvasZ;
  pg.wasDay = pg.drawnKey === 'day';
  c.width = c.height = 0;
  c.remove();
  pg.canvas = null;
  pg.canvasZ = 0;
  pg.canvasKey = '';
  standIn(pg);
  dropText(pg);
  if (pg.src.doc)
    pg.src.doc.getPage(pg.src.n).then(
      (page) => page.cleanup(),
      () => {}
    );
}
function keepThumb(pg, c, key) {
  const k = Math.min(1, THUMB_PX / Math.max(c.width, c.height)),
    t = document.createElement('canvas');
  t.width = Math.max(1, Math.round(c.width * k));
  t.height = Math.max(1, Math.round(c.height * k));
  t.getContext('2d').drawImage(c, 0, 0, t.width, t.height);
  t.toBlob(
    (b) => {
      t.width = t.height = 0;
      if (!b || pg.gone) return;
      if (pg.thumbUrl) URL.revokeObjectURL(pg.thumbUrl);
      pg.thumbUrl = URL.createObjectURL(b);
      pg.thumbKey = key;
      thumbed.add(pg);
      standIn(pg);
    },
    'image/webp',
    0.8
  );
}
// the small picture shows only while the page isn't drawn, and only in the paper's colours of the moment
function standIn(pg) {
  const as = pg.thumbKey === paperKey() && (pg.thumbOut || '') === (pg.out || ''),
    show = !pg.canvas && pg.thumbUrl && as ? `url("${pg.thumbUrl}")` : '';
  if (pg.inner.style.backgroundImage === show) return;
  pg.inner.style.backgroundImage = show;
  pg.inner.style.backgroundSize = show ? '100% 100%' : '';
}
// another file: every canvas and small picture of the last one goes now, not when the garbage is next collected
function forgetPages() {
  for (const p of [...details]) dropDetail(p);
  for (const p of drawn)
    if (p.canvas) {
      p.canvas.width = p.canvas.height = 0;
    }
  for (const p of thumbed) {
    p.gone = true;
    URL.revokeObjectURL(p.thumbUrl);
  }
  for (const p of pages) p.gone = true;
  for (const s of history) for (const p of s.order) p.gone = true;
  drawn.clear();
  thumbed.clear();
  texted.clear();
  seenIO.disconnect();
}
// The words over a page, for selecting, copying and find. A page's words are a few thousand elements (about 2 MB), so a
// page far from the view lets them go too, unless the selection runs through them, and builds them again when it's back.
function buildText(pg, page) {
  // asked for again while they are being built: ready when they are
  if (pg.tlDone) return pg.tlJob;
  pg.tlDone = true;
  const job = layWords(pg, page);
  pg.tlJob = job.catch(() => {});
  return job;
}
async function layWords(pg, page) {
  page = page || (await pg.src.doc.getPage(pg.src.n));
  const t = new pdfjs.TextLayer({
    textContentSource: page.streamTextContent({ includeMarkedContent: true, disableNormalization: true }),
    container: pg.tl,
    viewport: page.getViewport({ scale: 1 }),
  });
  await t.render();
  pg.tl.appendChild(el('div', 'endOfContent'));
  pg.tl.style.width = pg.w + 'px';
  pg.tl.style.height = pg.h + 'px';
  if (!pg.tlHooked) {
    pg.tlHooked = true;
    pg.tl.addEventListener('mousedown', () => pg.tl.classList.add('selecting'));
    addEventListener('pointerup', () => pg.tl.classList.remove('selecting'));
  }
  texted.add(pg);
  // words a replaced paragraph covers stay unselectable when the words are built again
  syncGone(pg);
  // where the words found stand on the page is read from here
  if (foundOn.has(pg)) drawMarks(pg);
}
const inSelection = (pg) => {
  const s = getSelection();
  return s.rangeCount > 0 && !s.isCollapsed && s.getRangeAt(0).intersectsNode(pg.tl);
};
function dropText(pg) {
  if (!texted.has(pg) || inSelection(pg)) return;
  texted.delete(pg);
  pg.tlDone = false;
  pg.hadCuts = false;
  pg.tl.replaceChildren();
  pg.tl.classList.remove('selecting');
}
function layoutAll() {
  pages.forEach((p, i) => {
    place(p);
    p.no.textContent = i + 1;
  });
  settleSoon();
}
/** The pages are drawn as sharp as they now show once they have stood still for a moment, `after` a move of that long. */
function settleSoon(after = 0) {
  clearTimeout(settleSoon.t);
  settled = false;
  settleSoon.t = setTimeout(() => {
    settled = true;
    pump();
    sharpenSoon();
  }, after + 160);
}
function setList() {
  list.replaceChildren(...pages.map((p) => p.el), addTile);
  layoutAll();
}

// ---------- zoom: around the pointer, easing, and sharp again when it settles ----------
const gutter = () => stage.offsetWidth - stage.clientWidth;
// The window is wide enough for the contents and the tools side by side; in a narrower one the contents take the tools'
// place (the same width as in styles.css)
const roomForBoth = () => innerWidth >= 1100;
const tocOn = () => tocPanel.classList.contains('on');
// whether the pages move over for the contents, or stay where they are with the contents over them
let tocPushes = store.get('dotany-pdf-toc-push') !== 'off';
const padL = () => {
  const tools = root.classList.contains('has-rail') && !pagesMode ? 86 : 0;
  if (!tocOn() || !tocPushes) return tools;
  return tools && roomForBoth() ? 276 + tools : 280;
};
const padR = () =>
  side.classList.contains('on') || hitPanel.classList.contains('on') ? Math.max(0, 280 - gutter()) : 0;
const PAGE_GAP = 16;
function fitZ() {
  const wide = rowsWidth(
      pages.map((p) => (((p.rot % 360) + 360) % 180 ? p.h : p.w)),
      layout
    ),
    gap = layout === 'one' ? 0 : PAGE_GAP;
  return clamp((stage.clientWidth - padL() - padR() - 48 - gap) / wide, 0.25, 1.5);
}
const syncPct = () => {
  pct.textContent = Math.round(zoom * 0.75 * 100) + '%';
};
// The pages near the view, found from page `i` outwards; `more` px past the view's edges count as near.
function pagesNear(i, more) {
  const box = stage.getBoundingClientRect(),
    out = [];
  // two misses in a row end a walk: beside a long page, a short one can already be out of view
  for (const d of [1, -1])
    for (let k = d > 0 ? i : i - 1, missed = 0; pages[k] && missed < 2; k += d) {
      const r = pages[k].el.getBoundingClientRect(),
        gone = d > 0 ? r.top > box.bottom + more : r.bottom < box.top - more;
      if (gone) missed++;
      else out.push([pages[k], r]);
    }
  return out;
}
// The pages move to where `change` puts them: laid out once, then the ones in view travel there from where they were
// (FLIP), which the compositor does on its own. Laying out thousands of pages again at every frame can't keep up.
let moving = [];
function movePages(change, timing) {
  const was = new Map(reduce ? [] : pagesNear(nowAt, stage.clientHeight * 2));
  moving.forEach((a) => a.cancel());
  moving = [];
  change();
  if (!reduce)
    for (const [p, b] of pagesNear(nowAt, 60)) {
      const a = was.get(p);
      if (!a) {
        moving.push(p.el.animate([{ opacity: 0 }, { opacity: 1 }], timing));
        continue;
      }
      if (Math.abs(a.left - b.left) < 0.5 && Math.abs(a.top - b.top) < 0.5 && Math.abs(a.width - b.width) < 0.5)
        continue;
      moving.push(
        p.el.animate(
          [
            {
              transformOrigin: '0 0',
              transform: `translate(${a.left - b.left}px, ${a.top - b.top}px) scale(${a.width / b.width})`,
            },
            { transformOrigin: '0 0', transform: 'none' },
          ],
          timing
        )
      );
    }
  settleSoon(reduce ? 0 : timing.duration);
}
// The pages at another zoom (or in another layout, `more` changing it), the point of the page at (cx, cy) in the view
// staying where it is. A page jumped to that still stands at the top stays at the top.
function rezoom(z, cx, cy, more) {
  const under = pages[pageAtY(stage.scrollTop + cy)];
  if (!under) return;
  const held = heldTop != null && Math.abs(stage.scrollTop - heldTop) < 2 && more,
    box = stage.getBoundingClientRect(),
    r0 = under.el.getBoundingClientRect(),
    x = box.left + cx,
    y = box.top + cy,
    ax = (x - r0.left) / r0.width,
    ay = (y - r0.top) / r0.height;
  zoom = z;
  if (more) more();
  pages.forEach((p) => place(p));
  if (held) {
    stage.scrollTop = pages[nowAt].el.offsetTop - topGap() + heldY * zoom;
    heldTop = stage.scrollTop;
    return;
  }
  const r = under.el.getBoundingClientRect();
  stage.scrollTop += r.top + ay * r.height - y;
  stage.scrollLeft += r.left + ax * r.width - x;
}
// `now`: at once, with no easing (the Mac's pinch, which the pages follow as the fingers move)
function zoomTo(z, cx = stage.clientWidth / 2, cy = stage.clientHeight / 2, keepFit = false, now = false) {
  if (!pages.length) return;
  z = clamp(z, 0.25, 6);
  fitted = keepFit;
  if (now) {
    moving.forEach((a) => a.cancel());
    moving = [];
    rezoom(z, cx, cy);
    settleSoon();
  } else movePages(() => rezoom(z, cx, cy), MOVE);
  syncPct();
}
const zoomBy = (k) => zoomTo(zoom * k);
function fitNow() {
  zoomTo(fitZ(), undefined, undefined, true);
}
stage.addEventListener(
  'wheel',
  (e) => {
    if (!(e.ctrlKey || e.metaKey) || pagesMode || !pages.length) return;
    e.preventDefault();
    const b = stage.getBoundingClientRect();
    zoomTo(zoom * Math.exp(-e.deltaY * 0.002), e.clientX - b.left, e.clientY - b.top);
  },
  { passive: false }
);
// The Mac's trackpad (gestures.js). Two fingers scroll the pages: that is the stage's own scrolling, with the system's
// momentum and WebKit's bounce at its ends, as in Preview; nothing here touches it. The pinch zooms about the fingers, the pages
// following them; the smart zoom (a double tap with two fingers) fits the page's width, and from there goes back to
// the zoom it came from.
// A wheel that a mouse-remapping program sends as a trackpad's scroll can leave the stage unscrolled; then it is
// scrolled by hand (gestures.js, rescueScroll). Registered after the Ctrl+wheel zoom above, which it leaves alone.
rescueScroll(stage);
pinch(stage, {
  zoom: (k, x, y) => {
    if (pagesMode || !pages.length) return;
    const b = stage.getBoundingClientRect();
    zoomTo(zoom * k, x - b.left, y - b.top, false, true);
  },
});
let beforeFit = 0;
if (mac)
  hear('smart-zoom', ({ x, y }) => {
    if (pagesMode || !pages.length) return;
    const b = stage.getBoundingClientRect();
    if (!fitted) {
      beforeFit = zoom;
      fitNow();
    } else if (beforeFit) {
      zoomTo(beforeFit, x - b.left, y - b.top);
      beforeFit = 0;
    } else zoomTo(zoom * 2, x - b.left, y - b.top);
  });
// the room the panels take changed: the pages move over once, and fit the room left when they were fitted
function syncPads(timing = GROW) {
  if (!pages.length || pagesMode || !opened) return syncPadsOnly();
  if (!padsChanged()) return;
  movePages(() => {
    if (fitted) rezoom(fitZ(), stage.clientWidth / 2, stage.clientHeight / 2, syncPadsOnly);
    else syncPadsOnly();
  }, timing);
  syncPct();
}
/** Pages one below the other, or two side by side; the page being read stays in view. */
function setLayout(v) {
  if (v === layout || !LAYOUTS.includes(v)) return;
  layout = v;
  store.set('dotany-pdf-layout', v === 'one' ? null : v);
  if (!pages.length || pagesMode) return syncLayout();
  movePages(() => rezoom(fitted ? fitZ() : zoom, stage.clientWidth / 2, stage.clientHeight / 2, syncLayout), MOVE);
  syncPct();
  syncPageNo();
}
function syncLayout() {
  root.classList.toggle('two-pages', layout !== 'one');
  root.classList.toggle('cover-alone', layout === 'cover');
}
syncLayout();
new ResizeObserver(() => {
  const on = innerWidth > 720;
  if (on !== root.classList.contains('has-rail')) placeTools();
  // no longer wide enough for both: the contents stay, the tool in hand is put down
  if (tool && tocOn() && !roomForBoth()) setTool('');
  if (fitted && pages.length && !pagesMode) {
    // what is being read stays in view while the pages grow and shrink with the window
    rezoom(fitZ(), stage.clientWidth / 2, stage.clientHeight / 2, syncPadsOnly);
    syncPct();
    settleSoon();
  } else if (!pagesMode && padsChanged()) syncPadsOnly();
  syncSeg();
  sharpenSoon();
}).observe(shell.app);
function placeTools() {
  const on = innerWidth > 720;
  root.classList.toggle('has-rail', on);
  if (on) rail.appendChild(seg);
  else pillRow.prepend(seg);
  syncPads();
  requestAnimationFrame(syncSeg);
}
let placedAt = '';
function syncSeg() {
  const on = toolBtns.find((b) => b.dataset.k === tool);
  segPill.style.opacity = on ? 1 : 0;
  const at = on ? [on.offsetLeft, on.offsetTop, on.offsetWidth, on.offsetHeight].join() : '';
  if (on && at !== placedAt) {
    placedAt = at;
    segPill.style.transform = `translate(${on.offsetLeft}px, ${on.offsetTop}px)`;
    segPill.style.width = on.offsetWidth + 'px';
    segPill.style.height = on.offsetHeight + 'px';
  }
}

// ---------- where you are ----------
const syncPageNo = () => {
  const [a, b] = pages.length ? rowOfPage(nowAt) : [0, 0];
  pageNo.textContent = `${a === b ? nowAt + 1 : `${a + 1}–${b + 1}`} / ${pages.length}`;
};
// The page at a height in the scrolled pages (the first of its row), or the one nearest to it. The rows go down the
// page in order, so it is found by halving, not by asking every page where it is.
function pageAtY(y) {
  if (!pages.length) return -1;
  let lo = 0,
    hi = pages.length - 1;
  while (lo < hi) {
    const m = (lo + hi + 1) >> 1;
    if (pages[m].el.offsetTop <= y) lo = m;
    else hi = m - 1;
  }
  const [a, b] = rowOfPage(lo),
    foot = Math.max(...[a, b].map((i) => pages[i].el.offsetTop + pages[i].el.offsetHeight));
  return b + 1 < pages.length && pages[b + 1].el.offsetTop - y < y - foot ? b + 1 : a;
}
// After a jump the page jumped to is the one being read, though a short one may leave the middle of the view to the
// next: where the jump ended (heldTop), and how far down that page it went (heldY), until the pages are scrolled on.
let heldTop = null,
  heldY = 0;
function whereAmI() {
  if (!pages.length || pagesMode) return;
  if (heldTop != null && Math.abs(stage.scrollTop - heldTop) < 2) {
    rememberSoon();
    return;
  }
  heldTop = null;
  const best = pageAtY(stage.scrollTop + stage.clientHeight / 2);
  // either page of the row being read is the one being read
  if (rowOfPage(best)[0] !== rowOfPage(nowAt)[0]) {
    nowAt = best;
    syncPageNo();
    letGoRows();
    markToc();
  }
  rememberSoon();
}
stage.addEventListener(
  'scroll',
  () => {
    // the pages passed on the way to a page are not being read: neither the number nor the contents follow them
    if (!gliding) whereAmI();
    hideSelBar();
    pump();
    wordsSoon();
    sharpenSoon();
  },
  { passive: true }
);
let scrollRaf = 0,
  gliding = false;
/** The pages scrolled to `top`, gliding there. From further than a view and a half away, only the last half view is
 *  glided: the pages in between would go by too fast to be seen, and none of them would be drawn in time. `hold`: a
 *  page was jumped to (see heldTop); `now`: at once. */
function glideTo(top, { hold = false, now = false } = {}) {
  cancelAnimationFrame(scrollRaf);
  heldTop = null;
  const end = () => {
    gliding = false;
    if (hold) heldTop = stage.scrollTop;
    whereAmI();
  };
  if (reduce || now) {
    stage.scrollTop = top;
    end();
    return;
  }
  top = clamp(top, 0, Math.max(0, stage.scrollHeight - stage.clientHeight));
  gliding = true;
  const view = stage.clientHeight,
    way = top - stage.scrollTop;
  if (Math.abs(way) > view * 1.5) stage.scrollTop = top - Math.sign(way) * view * 0.5;
  const from = stage.scrollTop,
    t0 = performance.now();
  const frame = (t) => {
    const k = clamp((t - t0) / 420, 0, 1),
      e = 1 - Math.pow(1 - k, 3);
    stage.scrollTop = from + (top - from) * e;
    if (k < 1) scrollRaf = requestAnimationFrame(frame);
    else end();
  };
  scrollRaf = requestAnimationFrame(frame);
}
stage.addEventListener(
  'wheel',
  () => {
    cancelAnimationFrame(scrollRaf);
    gliding = false;
  },
  { passive: true }
);
const topGap = () => (shell.chrome.offsetHeight || 53) + 16;
shell.place(
  scrollBar({
    stage,
    content: list,
    top: () => (shell.chrome.offsetHeight || 53) + 8,
    label: () => (pagesMode ? '' : pageNo.textContent),
    go: (y, glide) => glideTo(y, { now: !glide }),
  })
);
function goPage(i, y = 0, now = false) {
  i = clamp(i, 0, pages.length - 1);
  const p = pages[i];
  if (!p) return;
  nowAt = i;
  heldY = y;
  syncPageNo();
  markToc();
  glideTo(p.el.offsetTop - topGap() + y * zFor(p), { hold: true, now });
}
// the next row of pages (one page, or two side by side) or the one before
const turnPage = (d, now) => goPage(rowStep(nowAt, d, pages.length, layout), 0, now);
// Space (Shift+Space back): a page taller than the window is read a screen at a time, never past its own edge;
// one that fits, or whose edge is already in view, gives way to the next page
function spaceStep(d) {
  const p = pages[nowAt];
  if (!p) return;
  const [a, b] = rowOfPage(nowAt).map((i) => pages[i].el.getBoundingClientRect()),
    r = { top: a.top, bottom: Math.max(a.bottom, b.bottom) },
    s = stage.getBoundingClientRect(),
    top = s.top + topGap(),
    step = Math.max(80, s.bottom - top - 48);
  if (d > 0 && r.bottom > s.bottom + 1) glideTo(stage.scrollTop + Math.min(step, r.bottom - s.bottom + 16));
  else if (d < 0 && r.top < top - 1) glideTo(stage.scrollTop - Math.min(step, top - r.top));
  else turnPage(d);
}
pageNo.addEventListener('click', () => {
  sound();
  pageNo.hidden = true;
  pageBox.hidden = false;
  pageIn.value = nowAt + 1;
  pageIn.focus();
  pageIn.select();
});
const closePageIn = () => {
  pageBox.hidden = true;
  pageNo.hidden = false;
};
pageIn.addEventListener('blur', closePageIn);
pageIn.addEventListener('keydown', (e) => {
  e.stopPropagation();
  if (e.key === 'Enter') {
    const n = parseInt(pageIn.value, 10);
    if (n) goPage(n - 1);
    pageIn.blur();
  } else if (e.key === 'Escape') pageIn.blur();
});
inkfall(pageIn);
// a file reopens where you left it
const posKey = () => 'dotany-pdf-pos:' + fileName + ':' + fileSize;
const rememberSoon = () => {
  clearTimeout(rememberSoon.t);
  rememberSoon.t = setTimeout(() => {
    if (opened && store.get(posKey()) !== String(nowAt)) store.set(posKey(), String(nowAt));
  }, 500);
};

// ---------- forms: real fields, the family's caret ----------
const fieldKey = (pg, name) => pg.src.sid + '|' + name;
async function readFields(pg) {
  const page = await pg.src.doc.getPage(pg.src.n),
    vp = page.getViewport({ scale: 1 }),
    notes = await page.getAnnotations();
  if (notes.some((a) => a.dotanyMark)) await takeUp(pg);
  for (const a of notes) {
    const [x1, y1, x2, y2] = vp.convertToViewportRectangle(a.rect),
      x = Math.min(x1, x2),
      y = Math.min(y1, y2),
      w = Math.abs(x2 - x1),
      h = Math.abs(y2 - y1);
    if (a.subtype === 'Link' && (a.url || a.dest)) {
      const l = el('a', 'lnk');
      l.style.cssText = `left:${x}px;top:${y}px;width:${w}px;height:${h}px`;
      l.href = '#';
      if (a.url) l.title = a.url;
      // a web address is offered, not followed: the bar over the link says where it goes and Open hands it to the
      // system's browser (http and https only; any other address only shows where it points). A link inside the file
      // goes to its page
      const web = a.url && isWebAddress(a.url);
      if (web) l.classList.add('web');
      l.addEventListener('click', async (e) => {
        e.preventDefault();
        if (a.url) {
          if (web) offerLink(a.url, l);
          return;
        }
        const d = typeof a.dest === 'string' ? await pg.src.doc.getDestination(a.dest) : a.dest;
        if (!d) return;
        const n = (await pg.src.doc.getPageIndex(d[0])) + 1,
          i = pages.findIndex((p) => p.src.doc === pg.src.doc && p.src.n === n);
        if (i >= 0) goPage(i);
      });
      pg.flds.appendChild(l);
      continue;
    }
    if (a.subtype !== 'Widget' || !a.fieldName) continue;
    const key = fieldKey(pg, a.fieldName),
      info = { key, kind: '', x, y, w, h, a };
    const lockedField = () => a.readOnly || !rights.fill;
    if (a.fieldType === 'Tx') {
      const box = el('span', 'fld'),
        i = document.createElement(a.multiLine ? 'textarea' : 'input');
      if (!a.multiLine) i.type = a.password ? 'password' : 'text';
      i.id = 'fld-' + a.id;
      i.spellcheck = false;
      i.autocomplete = 'off';
      i.setAttribute('aria-label', a.alternativeText || a.fieldName);
      i.value = key in values ? values[key] : a.fieldValue || '';
      box.style.cssText = `left:${x}px;top:${y}px;width:${w}px;height:${h}px;font-size:${Math.min(h * 0.62, 12)}px`;
      box.appendChild(i);
      if (a.maxLen) i.maxLength = a.maxLen;
      i.addEventListener('change', () => {
        values[key] = i.value;
        commit();
      });
      i.addEventListener('keydown', (e) => e.stopPropagation());
      pg.flds.appendChild(box);
      info.kind = 'text';
      info.value = () => i.value;
      info.sync = () => {
        i.readOnly = lockedField();
      };
      pg.fields.push({
        key,
        set: (v) => {
          i.value = v == null ? a.fieldValue || '' : v;
        },
      });
      if (!a.multiLine) inkfall(i);
    } else if (a.fieldType === 'Btn' && (a.checkBox || a.radioButton)) {
      const b = el('button', 'fld-c' + (a.radioButton ? ' radio' : ''));
      b.type = 'button';
      b.id = 'fld-' + a.id;
      b.setAttribute('role', a.radioButton ? 'radio' : 'checkbox');
      b.setAttribute('aria-label', a.alternativeText || a.fieldName);
      const was = a.radioButton
        ? a.fieldValue === a.buttonValue
          ? a.buttonValue
          : null
        : !!(a.fieldValue && a.fieldValue !== 'Off');
      const now = () => (key in values ? values[key] : was);
      const isOn = () => (a.radioButton ? now() === a.buttonValue : !!now());
      b.style.cssText = `left:${x}px;top:${y}px;width:${w}px;height:${h}px`;
      b.innerHTML =
        '<svg viewBox="0 0 24 24" aria-hidden="true"><path class="tick" pathLength="1" d="M4 12l5 5L20 6"/></svg>';
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => {
        if (lockedField()) return;
        sound();
        values[key] = a.radioButton ? a.buttonValue : !isOn();
        pages.forEach((p) =>
          p.fields.forEach((f) => {
            if (f.key === key) f.paint();
          })
        );
        commit();
      });
      const paint = () => b.setAttribute('aria-checked', String(isOn()));
      paint();
      pg.flds.appendChild(b);
      info.kind = 'check';
      info.value = isOn;
      info.sync = () => {
        b.disabled = lockedField();
      };
      pg.fields.push({ key, set: paint, paint });
    } else if (a.fieldType === 'Ch') {
      const opts = (a.options || []).map((o) => ({ value: o.exportValue, label: o.displayValue || o.exportValue }));
      const first = Array.isArray(a.fieldValue) ? a.fieldValue[0] : a.fieldValue;
      const now = () => (key in values ? values[key] : first || '');
      const box = el('button', 'fld fld-ch');
      box.type = 'button';
      box.id = 'fld-' + a.id;
      box.setAttribute('aria-label', a.alternativeText || a.fieldName);
      box.dataset.file = '';
      box.style.cssText = `left:${x}px;top:${y}px;width:${w}px;height:${h}px;font-size:${Math.min(h * 0.62, 12)}px`;
      const paint = () => {
        const o = opts.find((p) => p.value === now());
        box.textContent = o ? o.label : now();
      };
      paint();
      box.addEventListener('mousedown', (e) => e.preventDefault());
      box.addEventListener('click', () => {
        if (lockedField()) return;
        sound();
        shell.openPop(
          box,
          opts.map((o) => ({ value: o.value, label: o.label, raw: true, on: o.value === now() })),
          (v) => {
            values[key] = v;
            pages.forEach((p) =>
              p.fields.forEach((f) => {
                if (f.key === key) f.paint();
              })
            );
            commit();
          }
        );
      });
      pg.flds.appendChild(box);
      info.kind = 'text';
      info.value = () => box.textContent;
      info.sync = () => {
        box.disabled = lockedField();
      };
      pg.fields.push({ key, set: paint, paint });
    }
    if (info.kind) {
      (pg.fieldsInfo || (pg.fieldsInfo = [])).push(info);
      info.sync();
    }
  }
}
// ---------- marks: everything is kept in the page's own coordinates ----------
// A point on screen to the page's own coordinates: the page's box, then .pg-in's transform (turned(): the zoom and the
// turn) undone; the marks' SVG fills .pg-in with a viewBox of the page's size, so that is the page. Not getScreenCTM():
// WebKit leaves out the scale of an ancestor's CSS transform (WebKit bug 209220), so in the Mac's WKWebView a stroke or a
// highlight landed `zoom` times as far from the page's corner as the pointer was.
const toPage = (pg, cx, cy) => {
  const r = pg.el.getBoundingClientRect(),
    m = new DOMMatrix(getComputedStyle(pg.inner).transform).inverse(),
    p = m.transformPoint(new DOMPoint(cx - r.left, cy - r.top));
  return { x: p.x, y: p.y };
};
/** The other way: a point of the page's to the screen. */
const toScreen = (pg, x, y) => {
  const r = pg.el.getBoundingClientRect(),
    p = new DOMMatrix(getComputedStyle(pg.inner).transform).transformPoint(new DOMPoint(x, y));
  return { x: p.x + r.left, y: p.y + r.top };
};
const pageAt = (e) => {
  const c = e.target.closest ? e.target.closest('.pg') : null;
  return c ? c.__pg : null;
};
const HL = { red: 'var(--c-red)', blue: 'var(--c-blue)', green: 'var(--c-green)', gray: 'var(--c-gray)' };
// the same four, as the day's colours: a highlight on white paper is the day's, in the window at night too, and in the
// file. On the dark paper it is the night's (styles.css)
const HL_HEX = { red: '#B3261E', blue: '#1F4FA8', green: '#2C6E49', gray: '#75716B' };
// a highlight's colour is one of those names, or the custom colour's '#RRGGBB'
const hlHex = (c) => HL_HEX[c] || c,
  hlStrength = (c) => (HL[c] ? THIN : strengthOf(c));
const smooth = (a) => {
  if (a.length < 4) return `M${a[0]} ${a[1]}h.01`;
  let d = `M${a[0]} ${a[1]}`;
  for (let i = 2; i < a.length - 2; i += 2)
    d += `Q${a[i]} ${a[i + 1]} ${(a[i] + a[i + 2]) / 2} ${(a[i + 1] + a[i + 3]) / 2}`;
  return d + `L${a[a.length - 2]} ${a[a.length - 1]}`;
};
// a brush stroke drawn as handwriting (ink.js): its outline, filled; empty for one with no widths, drawn as a plain line.
// One read back from the file has its outline as it was written there (saved-marks.js)
const edgeOf = (m) => m.edge || (m.w ? inkOutline(m.pts, m.w, m.size) : []);
const svgEl = (t, attrs, parent) => {
  const e = document.createElementNS(svgNS, t);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  if (parent) parent.appendChild(e);
  return e;
};
// a mark just made is drawn from its first word to its last, one line of words after another
const fresh = new WeakSet();
const arrive = (m, i, e) => {
  if (reduce || !fresh.has(m)) return;
  const turn = m.rects[i][4] || 0;
  e.style.transformBox = 'fill-box';
  e.style.transformOrigin = turn === 270 ? '50% 100%' : turn === 180 ? '100% 50%' : turn ? '50% 0' : '0 50%';
  e.animate([{ transform: turn % 180 ? 'scaleY(0)' : 'scaleX(0)' }, { transform: 'none' }], {
    ...MOVE,
    delay: Math.min(i, 6) * 70,
    fill: 'backwards',
  });
};
function drawMarks(pg) {
  // a saved note PDF.js was drawing has been changed, or is as it was again: the page is drawn without it, or with it
  if (syncLeftOut(pg)) pump();
  if (pg.pvDoc || pg.marks.some((m) => m.t === 'edit')) previewSoon(pg);
  pg.svg.textContent = pg.hls.textContent = '';
  for (const m of pg.marks) {
    if (m === editing || inFile(pg, m)) continue;
    if (m.t === 'edit') {
      // the page as drawn (previewPage) may already show it: as it is now, or opened (its old words gone, nothing in
      // their place); otherwise the old words are covered and the new ones drawn over them, until it does
      const inPage = pg.shown && pg.shown.get(m),
        now = m === openMark ? 'open' : blockSig(m);
      if (inPage === now) continue;
      if (inPage !== 'open')
        svgEl('rect', { x: m.ox - 1, y: m.oy - 1, width: m.ow + 2, height: m.oh + 3, class: 'm-cover' }, pg.svg);
      if (m !== openMark) {
        const f = svgEl('foreignObject', { x: m.x, y: m.y, width: m.w + 2, height: m.h + m.lh }, pg.svg),
          d = el('div', 'm-edit');
        d.textContent = m.text;
        Object.assign(d.style, editStyle(m), { color: m.color });
        f.appendChild(d);
      }
      continue;
    }
    if (m.t === 'hl' && isLine(m))
      m.rects.forEach((r, i) => {
        const [x, y, width, height] = lineOn(m.kind, r);
        arrive(
          m,
          i,
          svgEl(
            'rect',
            {
              x,
              y,
              width,
              height,
              rx: Math.min(width, height) / 2,
              class: 'm-line',
              'data-c': m.color,
              fill: hlHex(m.color),
            },
            pg.svg
          )
        );
      });
    else if (m.t === 'hl')
      m.rects.forEach((r, i) =>
        arrive(
          m,
          i,
          svgEl(
            'rect',
            {
              x: r[0],
              y: r[1],
              width: r[2],
              height: r[3],
              rx: 1,
              class: 'm-hl',
              'data-c': m.color,
              fill: hlHex(m.color),
              'fill-opacity': hlStrength(m.color),
            },
            pg.hls
          )
        )
      );
    else if (m.t === 'brush' && (m.w || m.edge))
      inkEls.set(m, svgEl('path', { d: closedPath(edgeOf(m)), fill: m.color, 'data-ink': m.color }, pg.svg));
    else if (m.t === 'brush')
      inkEls.set(
        m,
        svgEl(
          'path',
          {
            d: smooth(m.pts),
            fill: 'none',
            stroke: m.color,
            'stroke-width': m.size,
            'stroke-linecap': 'round',
            'stroke-linejoin': 'round',
            'data-ink': m.color,
          },
          pg.svg
        )
      );
    else if (m.t === 'text') {
      const t = svgEl(
        'text',
        {
          x: m.x,
          y: m.y + m.size * 0.6,
          fill: m.color,
          'font-size': m.size,
          'font-weight': m.bold ? 700 : 400,
          class: 'm-text',
          'data-ink': m.color,
        },
        pg.svg
      );
      if (m.font) t.style.fontFamily = noteFace(m);
      t.textContent = m.words;
    } else if (m.t === 'box') {
      // at night white stays the paper and black ink is light, as the other marks'
      if (m.fill)
        svgEl('rect', { ...boxPlace(m), fill: m.fill, class: m.fill === '#FFFFFF' ? 'm-redact paper' : '' }, pg.svg);
      if (m.stroke)
        svgEl(
          'rect',
          { ...boxPlace(m), fill: 'none', stroke: m.stroke, 'stroke-width': m.size, 'data-ink': m.stroke },
          pg.svg
        );
    } else if (m.t === 'redact') {
      // at night the ink stays black and white stays the paper, as each looks on the page
      const c = (m.color || INK).toUpperCase();
      svgEl(
        'rect',
        {
          x: m.x,
          y: m.y,
          width: m.w,
          height: m.h,
          fill: c,
          class: 'm-redact' + (c === INK ? ' ink' : c === '#FFFFFF' ? ' paper' : ''),
        },
        pg.svg
      );
    } else if (m.t === 'sign') {
      const s = svgEl('svg', { x: m.x, y: m.y, width: m.w, height: m.h, viewBox: `0 0 ${m.sig.w} ${m.sig.h}` }, pg.svg);
      if (m.sig.img) svgEl('image', { href: m.sig.img, width: m.sig.w, height: m.sig.h }, s);
      else
        m.sig.strokes.forEach((a) =>
          svgEl(
            'path',
            {
              d: smooth(a),
              fill: 'none',
              stroke: INK,
              'stroke-width': 2.4,
              'stroke-linecap': 'round',
              'stroke-linejoin': 'round',
              'data-ink': INK,
            },
            s
          )
        );
    }
  }
  drawNumber(pg);
  paintSel(pg);
  syncGone(pg);
  if (hoverBlock && hoverBlock.pg === pg && hoverBlock.src !== openMark) {
    const k = hoverBlock.src;
    svgEl('rect', { x: k.x - 3, y: k.y - 2, width: k.w + 6, height: k.h + 4, rx: 2, class: 'm-pick' }, pg.svg);
  }
  const f = foundOn.get(pg);
  if (f)
    placesOf(f).forEach((rects, k) =>
      rects.forEach((r) =>
        svgEl(
          'rect',
          {
            x: r[0],
            y: r[1],
            width: r[2],
            height: r[3],
            rx: 1,
            class: hitAt && hitAt.f === f && hitAt.k === k ? 'm-hit cur' : 'm-hit',
          },
          pg.svg
        )
      )
    );
  // the snapshot's rectangle, until it is copied, saved or let go
  if (capture && capture.pg === pg)
    svgEl('rect', { x: capture.x, y: capture.y, width: capture.w, height: capture.h, class: 'm-cap' }, pg.svg);
  if (picked && picked.pg === pg) {
    const b = boxOf(picked.m);
    // a rectangle shows where it is by its own line, and one with none by a line just there
    if (picked.m.t !== 'box')
      svgEl('rect', { x: b.x - 2, y: b.y - 2, width: b.w + 4, height: b.h + 4, rx: 2, class: 'm-pick' }, pg.svg);
    else if (!picked.m.stroke) svgEl('rect', { ...boxPlace(picked.m), class: 'm-pick' }, pg.svg);
    if (picked.m.t === 'sign' || picked.m.t === 'redact')
      svgEl('rect', { x: b.x + b.w - 3, y: b.y + b.h - 3, width: 7, height: 7, rx: 1, class: 'm-grip' }, pg.svg);
    // a rectangle is pulled by any side or corner
    if (picked.m.t === 'box')
      for (const [gx, gy] of [
        [0, 0],
        [1, 0],
        [0, 1],
        [1, 1],
      ])
        svgEl('circle', { cx: b.x + gx * b.w, cy: b.y + gy * b.h, r: 4 / zFor(pg), class: 'm-knob' }, pg.svg);
  }
}
const boxPlace = (m) => ({ x: m.x, y: m.y, width: m.w, height: m.h });
const textMeter = document.createElement('canvas').getContext('2d');
const fontText = () => getComputedStyle(root).getPropertyValue('--font-text');
// a note's words: the computer's font picked for it, else the family's
const noteFace = (m) => (m.font ? cssName(m.font) + ', ' : '') + fontText();
function boxOf(m) {
  // the place the file shows a note in, while it is the file's drawing of it that shows
  if (m.lent && m.lent.look === noteLook(m)) return m.lent;
  if (m.t === 'text') {
    textMeter.font = `${m.bold ? 700 : 400} ${m.size}px ${noteFace(m)}`;
    return { x: m.x, y: m.y, w: textMeter.measureText(m.words).width, h: m.size * 1.2 };
  }
  if (m.t === 'brush') {
    const [x, y] = [0, 1].map((k) => m.pts.filter((_, i) => i % 2 === k)),
      r = m.size / 2,
      [l, t] = [Math.min(...x) - r, Math.min(...y) - r];
    return { x: l, y: t, w: Math.max(...x) + r - l, h: Math.max(...y) + r - t };
  }
  return { x: m.x, y: m.y, w: m.w, h: m.h };
}
// how near a rectangle's line the pointer takes hold of it, on screen (px)
const GRIP = 7;
/** The mark a press at `p` is about when no tool of its own is in hand: what stands on the page (a note, a signature, a
 *  redaction), else the stroke whose line is there. */
function markUnder(pg, p) {
  const r = 4 / zFor(pg),
    on = markAt(pg, p, ['text', 'sign', 'redact', 'box'].filter(allowed));
  if (on || !allowed('brush')) return on;
  return pg.marks.findLast((m) => m.t === 'brush' && inkTouches(m.pts, p.x, p.y, r + m.size * 0.6)) || null;
}
function markAt(pg, p, kinds) {
  for (let i = pg.marks.length - 1; i >= 0; i--) {
    const m = pg.marks[i];
    if (!kinds.includes(m.t)) continue;
    if (m.t === 'box') {
      if (onBox(m, p, GRIP / zFor(pg))) return m;
      continue;
    }
    const b = boxOf(m);
    if (p.x >= b.x - 3 && p.x <= b.x + b.w + 3 && p.y >= b.y - 3 && p.y <= b.y + b.h + 3) return m;
  }
  return null;
}
// where several marks share the words, the one nearest the pointer: the line under them from their lower part
const hlAt = (pg, p) => {
  let part = 0;
  const here = pg.marks.filter(
    (m) =>
      m.t === 'hl'
      && m.rects.some((r) => {
        const across = acrossOf(r, p.x, p.y);
        if (across < 0 || across > (m.kind === 'under' ? 1.2 : 1)) return false;
        part = across;
        return true;
      })
  );
  const want = part > 0.75 ? 'under' : part > 0.35 && part < 0.7 ? 'strike' : 'hl';
  return here.findLast((m) => (m.kind || 'hl') === want) || here[here.length - 1];
};

// the brush's eraser: a stroke it passes over goes whole. Each stroke's drawn path, so an erased one fades out where it is
const inkEls = new WeakMap();
/** The eraser's ring on screen (px). */
const ERASER = 16;
function eraseAt(pg, cx, cy) {
  const p = toPage(pg, cx, cy),
    r = ERASER / 2 / zFor(pg),
    // a handwritten stroke is at most 1.2 brush sizes wide (ink.js)
    gone = pg.marks.filter((m) => m.t === 'brush' && inkTouches(m.pts, p.x, p.y, r + m.size * 0.6));
  if (!gone.length) return 0;
  pg.marks = pg.marks.filter((m) => !gone.includes(m));
  gone.forEach((m) => inkEls.get(m)?.classList.add('m-gone'));
  clearTimeout(pg.goneSoon);
  pg.goneSoon = setTimeout(() => drawMarks(pg), reduce ? 0 : 160);
  return gone.length;
}
async function clearInk() {
  let n = 0;
  // the strokes saved on pages that haven't been read yet, too
  await Promise.all(pages.map((pg) => pg.src.doc && fieldsNow(pg).catch(() => {})));
  pages.forEach((pg) => {
    const gone = pg.marks.filter((m) => m.t === 'brush');
    if (!gone.length) return;
    n += gone.length;
    pg.marks = pg.marks.filter((m) => m.t !== 'brush');
    gone.forEach((m) => inkEls.get(m)?.classList.add('m-gone'));
    clearTimeout(pg.goneSoon);
    pg.goneSoon = setTimeout(() => drawMarks(pg), reduce ? 0 : 160);
  });
  if (!n) return;
  commit();
  say('已清除全部笔迹');
}
// the page under a point while the pointer is captured (the event's own target is then the list)
const pageUnder = (cx, cy) => {
  const c = document.elementFromPoint(cx, cy)?.closest('.pg');
  return c ? c.__pg : null;
};

let picked = null,
  editing = null,
  editingPg = null,
  drag = null,
  // the snapshot tool's rectangle: { pg, x, y, w, h } in the page's units
  capture = null;
// a PDF only knows where each word sits, so its paragraphs are worked out from its lines (paragraphs.js)
async function readBlocks(pg) {
  if (pg.blocks || !pg.src.doc) return pg.blocks || [];
  pg.blocks = [];
  const page = await pg.src.doc.getPage(pg.src.n),
    vp = page.getViewport({ scale: 1 }),
    tc = await page.getTextContent({ disableNormalization: true });
  await page.getOperatorList();
  // a table's lines and other rules on the page: words on either side of one are never one paragraph (a table's column
  // would otherwise read as one, its cells as its lines)
  const rules = await own.pageRules(pg.src.sid, pg.src.n, pg.vt || [], pg.h).catch(() => []);
  const ruleBetween = (k, l) =>
    rules.some(
      (r) =>
        // below the first line's words and their underline, above the next line's words
        r[1] > k.lastBase + k.size * 0.35
        && r[1] < l.base - l.h * 0.7
        && r[0] < Math.min(l.right, k.x + k.w)
        && r[2] > Math.max(l.x, k.x)
    );
  const items = tc.items
    .filter((i) => i.str)
    .map((i) => {
      const a = pdfjs.Util.transform(vp.transform, i.transform),
        h = Math.hypot(a[2], a[3]);
      return { s: i.str, x: a[4], base: a[5], w: i.width, h, f: i.fontName };
    });
  const blocks = paragraphs(linesOf(items), ruleBetween);
  for (const k of blocks) {
    const font = page.commonObjs.has(k.f) ? page.commonObjs.get(k.f) : null,
      name = (font && font.name) || '';
    k.serif =
      /serif|song|ming|times|georgia|garamond|palatino|antiqua|baskerville|caslon|cambria|constantia|minion|bodoni|didot|charter|century|crimson|cormorant/i.test(
        name
      ) && !/sans/i.test(name);
    k.bold = /bold|black|heavy/i.test(name);
    k.color = INK;
  }
  // the words' colour is read off the page as drawn by day: the canvas on screen, or, for a page that was drawn and has
  // since given its canvas back, the same page drawn again for the moment it takes to read it
  const from =
    pg.canvas && pg.canvasKey === 'day'
      ? { c: pg.canvas, z: pg.canvasZ }
      : !pg.canvas && pg.wasDay && blocks.length
        ? await dayCopy(pg)
        : null;
  if (from) {
    const g = from.c.getContext('2d', { willReadFrequently: !!from.own }),
      z = from.z;
    for (const k of blocks) {
      const d = g.getImageData(k.x * z, k.y * z, Math.max(1, k.w * z), Math.max(1, Math.min(k.size, k.h) * z)).data;
      let low = 999,
        at = 0;
      for (let i = 0; i < d.length; i += 4) {
        const v = d[i] + d[i + 1] + d[i + 2];
        if (v < low) {
          low = v;
          at = i;
        }
      }
      if (low < 450 && Math.abs(d[at] - d[at + 2]) > 40)
        k.color =
          '#'
          + [d[at], d[at + 1], d[at + 2]]
            .map((n) => n.toString(16).padStart(2, '0'))
            .join('')
            .toUpperCase();
    }
    if (from.own) from.c.width = from.c.height = 0;
  }
  pg.blocks = blocks;
  return blocks;
}
// one at a time, so asking for every page's paragraphs at once (the edit tool, a Word export) never draws them all at once
let copying = Promise.resolve();
function dayCopy(pg) {
  const z = Math.min(pg.wasZ || 2, 2),
    run = copying
      .then(async () => {
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(pg.w * z));
        c.height = Math.max(1, Math.round(pg.h * z));
        const page = await pg.src.doc.getPage(pg.src.n);
        await page.render({
          canvasContext: c.getContext('2d', { willReadFrequently: true }),
          viewport: page.getViewport({ scale: z }),
          annotationMode: pdfjs.AnnotationMode.ENABLE_FORMS,
        }).promise;
        if (!pg.canvas) page.cleanup();
        return { c, z, own: true };
      })
      .catch(() => null);
  copying = run;
  return run;
}
const editMark = (pg, id) => pg.marks.find((x) => x.t === 'edit' && x.bid === id);
function blockAt(pg, p) {
  const hit = (x, y, w, h) => p.x >= x - 3 && p.x <= x + w + 3 && p.y >= y - 3 && p.y <= y + h + 3;
  for (const x of pg.marks) if (x.t === 'edit' && hit(x.x, x.y, x.w, x.h)) return x;
  return (pg.blocks || []).find((k) => !editMark(pg, k.id) && hit(k.x, k.y, k.w, k.h)) || null;
}
function markFor(pg, src) {
  if (src.t === 'edit') return src;
  const x = {
    t: 'edit',
    bid: src.id,
    ox: src.x,
    oy: src.y,
    ow: src.w,
    oh: src.h,
    x: src.x,
    y: src.firstBase - src.lh / 2 - src.size * 0.43,
    w: src.w,
    h: src.h,
    size: src.size,
    lh: src.lh,
    text: src.text,
    serif: src.serif,
    bold: src.bold,
    color: src.color,
    justify: src.lines > 1,
    // a line on its own (a heading, a label, a table's cell) grows to the right as it's typed into, up to the page's
    // margin, before it breaks; a paragraph of several lines keeps its width and breaks where it did
    one: src.lines === 1,
    w0: src.w,
    // a first line set in from the rest stays set in (a paragraph's indent; not one centred line among others)
    indent: src.lines > 1 && src.first - src.x > 0.5 && src.first - src.x < src.size * 4 ? src.first - src.x : 0,
    // the first line's baseline on the page, where the words go back
    base: src.firstBase,
  };
  pg.marks.unshift(x);
  settle(x);
  return x;
}
// The paragraph placed so its first line's baseline, as the words are laid out now (their fonts' own heights), is the
// original's: the words go back on the line they came from
function settle(x) {
  const l = blockLines(x)[0];
  if (l && x.base != null) x.y += x.base - l.y;
}
const blockFont = (x) => (x.serif ? "'Noto Serif SC', serif" : 'var(--font-text)');
// An edited paragraph's words: first the computer's own fonts that stand for the ones it was written in (read from the
// page by paragraphStyle), then the family's; the spacing and the heavier stroke the original had. The save writes them
// the same way (save.rs), so the lines break where they break here. No kerning and no ligatures: the file has neither
const cssName = (f) => '"' + f.replace(/["\\]/g, '\\$&') + '"';
const editFont = (x) => (x.fonts && x.fonts.length ? x.fonts.map(cssName).join(', ') + ', ' : '') + blockFont(x);
// The computer's fonts, for the list a person picks from: asked for when a paragraph is opened, and asked again after
// a while, so one installed meanwhile turns up (the backend reads the font folders again once its list is 20 s old)
let sysFonts = null,
  sysAt = 0;
function systemFonts() {
  if (!sysFonts || Date.now() - sysAt > 20000) {
    sysAt = Date.now();
    sysFonts = own.installedFonts().catch(() => []);
  }
  return sysFonts;
}
// a family's name in the language on screen, where the font has one (微软雅黑 for Microsoft YaHei)
const fontName = (f) => {
  const l = f.local || {};
  return l[lang] || (lang === 'zh' ? l['zh-Hant'] : lang === 'zh-Hant' ? l.zh : '') || f.name;
};
const knownFont = (list, n) => n && list.find((f) => f.name.toLowerCase() === n.toLowerCase());
const editStyle = (x) => ({
  fontSize: x.size + 'px',
  lineHeight: x.lh + 'px',
  fontFamily: editFont(x),
  fontWeight: x.bold ? 700 : 400,
  fontSynthesis: 'none',
  letterSpacing: (x.tc || 0) + 'px',
  wordSpacing: (x.tw || 0) + 'px',
  webkitTextStroke: x.stroke ? `${x.stroke}px ${x.color}` : '',
  fontKerning: 'none',
  fontVariantLigatures: 'none',
  textAlign: x.justify ? 'justify' : 'left',
  textIndent: (x.indent || 0) + 'px',
});
// Fonts the program carries for a family the Mac hasn't got (Carlito, for Calibri): the save embeds them, so the page
// loads them too, or it would draw the next family in the list and break the lines elsewhere. Asked once per family;
// any other family is refused and stays as CSS finds it
const carriedFaces = new Map();
function carry(fonts) {
  if (!mac || !fonts) return Promise.resolve();
  for (const f of fonts)
    if (!carriedFaces.has(f))
      carriedFaces.set(
        f,
        Promise.all(
          [false, true].map(async (bold) => {
            const face = new FontFace(f, await own.carriedFont(f, bold), { weight: bold ? '700' : '400' });
            document.fonts.add(await face.load());
          })
        ).catch(() => {})
      );
  return Promise.all(fonts.map((f) => carriedFaces.get(f)));
}
// How the paragraph was written, read from its page: its fonts, size, colour, spacing and weight, in place of what the
// window guessed from how it looks. True when it changed
async function styleMark(pg, x) {
  if (x.styled || !pg.src.doc || pg.src.sid < 0 || !pg.src.n) return false;
  x.styled = true;
  let s = null;
  try {
    [s] = await own.paragraphStyle(pg.src.sid, pg.src.n, pg.vt || [], pg.h, [
      { x: x.ox, y: x.oy, w: x.ow, h: x.oh, text: x.text },
    ]);
  } catch {
    /* the guesses stay */
  }
  if (!s || pg.gone) return false;
  await carry(s.fonts);
  if (pg.gone) return false;
  // the first line stays on the baseline it has now (the original's, or where it was moved to)
  const was = (blockLines(x)[0] || {}).y;
  // what the answer leaves out (a backend that knows only the fonts) stays as the window guessed it
  const got = {
    fonts: s.fonts,
    size: s.size,
    color: s.color,
    bold: s.bold,
    boldFace: s.bold_face,
    stroke: s.stroke,
    tc: s.tc,
    tw: s.tw,
  };
  // a font the person has picked meanwhile stays; the page's goes behind Follow Original
  for (const k in got) if (got[k] != null) (x.fontPicked && k in x.auto ? x.auto : x)[k] = got[k];
  const now = (blockLines(x)[0] || {}).y;
  if (was != null && now != null) x.y += was - now;
  return true;
}
// the words a block replaced can't be selected or found any more
function syncGone(pg) {
  const cuts = pg.marks.filter((x) => x.t === 'edit');
  if (!pg.tlDone || (!cuts.length && !pg.hadCuts)) return;
  pg.hadCuts = cuts.length > 0;
  pg.tl.querySelectorAll('span:not(.markedContent)').forEach((s) => {
    const r = s.getBoundingClientRect(),
      c = toPage(pg, r.left + r.width / 2, r.top + r.height / 2);
    s.classList.toggle(
      'gone',
      cuts.some((x) => c.x >= x.ox && c.x <= x.ox + x.ow && c.y >= x.oy && c.y <= x.oy + x.oh)
    );
  });
}
const blockBar = el('div', 'sel-bar block-bar');
blockBar.id = 'blockBar';
shell.place(blockBar);
function placeBlockBar() {
  if (!openMark) return;
  const r = blockBox.getBoundingClientRect(),
    w = blockBar.offsetWidth,
    h = blockBar.offsetHeight,
    top = r.top - h - 10;
  blockBar.style.left = clamp(r.left + r.width / 2 - w / 2, 8, innerWidth - w - 8) + 'px';
  blockBar.style.top = (top < topGap() - 8 ? r.bottom + 10 : top) + 'px';
}
function drawBlockBar() {
  const x = openMark;
  blockBar.textContent = '';
  const tweak = () => {
    fitBlock();
    placeBlockBar();
  };
  const btn = (id, n, tip, run) => {
    const c = el('button', 'tb');
    c.type = 'button';
    c.id = id;
    c.innerHTML = icon(n);
    c.setAttribute('aria-label', T(tip));
    c.dataset.tip = T(tip);
    c.addEventListener('mousedown', (e) => e.preventDefault());
    c.addEventListener('click', () => {
      sound();
      run(c);
    });
    return c;
  };
  const size = el('span', 'block-size dyn');
  const setSize = (v) => {
    v = clamp(v, 6, 48);
    x.lh = (x.lh * v) / x.size;
    // a stroke that makes a face heavier grows with the words
    if (x.stroke) x.stroke = (x.stroke * v) / x.size;
    x.size = v;
    size.textContent = Math.round(v) + ' pt';
    tweak();
  };
  const bold = btn('blockBold', 'bold', '加粗', (c) => {
    x.bold = !x.bold;
    // one of the computer's fonts without a bold face (宋体) is drawn heavier with a stroke, as the save writes it
    if (x.fonts && x.fonts.length && !x.boldFace) x.stroke = x.bold ? x.size * 0.03 : 0;
    c.setAttribute('aria-pressed', String(x.bold));
    tweak();
  });
  bold.setAttribute('aria-pressed', String(!!x.bold));
  const row = el('div', 'sw-row');
  const dots = SWATCHES.map((v) => {
    const c = el('button', 'swatch');
    c.type = 'button';
    c.dataset.c = v;
    c.style.setProperty('--c', v);
    c.setAttribute('aria-label', v);
    c.setAttribute('aria-pressed', String(v === x.color));
    c.addEventListener('mousedown', (e) => e.preventDefault());
    c.addEventListener('click', () => {
      sound();
      x.color = v;
      dots.forEach((d) => d.setAttribute('aria-pressed', String(d === c)));
      tweak();
    });
    row.appendChild(c);
    return c;
  });
  const back = el('button', 'tb', T('还原'));
  back.type = 'button';
  back.id = 'blockRestore';
  back.addEventListener('mousedown', (e) => e.preventDefault());
  back.addEventListener('click', () => {
    sound();
    const pg = openPg,
      was = !openNew;
    openMark = null;
    openPg = null;
    blockBox.remove();
    blockBar.classList.remove('on');
    pg.marks = pg.marks.filter((y) => y !== x);
    drawMarks(pg);
    if (was) commit();
  });
  const font = el('button', 'tb block-font'),
    fontNow = el('span', 'block-font-n');
  font.type = 'button';
  font.id = 'blockFont';
  font.setAttribute('aria-label', T('字体'));
  font.dataset.tip = T('字体');
  font.append(fontNow);
  font.insertAdjacentHTML('beforeend', icon('chevron'));
  font.addEventListener('mousedown', (e) => e.preventDefault());
  font.addEventListener('click', async () => {
    sound();
    const list = await systemFonts();
    if (openMark !== x) return;
    const auto = (x.fontPicked ? x.auto.fonts : x.fonts) || [],
      autoFont = knownFont(list, auto[0]);
    fontMenu(font, list, {
      text: x.text,
      first: '跟随原文',
      firstNote: autoFont ? fontName(autoFont) : auto[0] || '',
      firstOn: !x.fontPicked,
      isOn: (f) => x.fontPicked && x.fonts[0] === f.name,
      pick: (f) => pickFont(x, f),
      back: () => blockBox.focus(),
    });
  });
  const n = x.fonts && x.fonts[0];
  fontNow.textContent = n || T('跟随原文');
  systemFonts().then((list) => {
    const f = knownFont(list, n);
    if (openMark !== x || !f) return;
    fontNow.textContent = fontName(f);
    placeBlockBar();
  });
  // the paragraph kept as it is now, as clicking beside it or Esc keeps it
  const done = el('button', 'btn primary', T('完成'));
  done.type = 'button';
  done.id = 'blockDone';
  done.addEventListener('mousedown', (e) => e.preventDefault());
  done.addEventListener('click', () => {
    sound();
    finishBlock();
  });
  blockBar.append(
    font,
    el('i', 'sep'),
    btn('blockSmaller', 'minus', '缩小', () => setSize(x.size - 1)),
    size,
    btn('blockBigger', 'plus', '放大', () => setSize(x.size + 1)),
    el('i', 'sep'),
    bold,
    el('i', 'sep'),
    row,
    el('i', 'sep'),
    back,
    done
  );
  size.textContent = Math.round(x.size) + ' pt';
}
// A font from the computer's, each name drawn in its own face, under a first row that undoes the pick (an edited
// paragraph's Follow Original, a note's Default Font). A search above; the arrow keys, Enter and Esc as in New's list
function fontMenu(btn, list, o) {
  // by the names as they read on screen; for words in Chinese, Japanese or Korean, the fonts that have their
  // characters first
  const east = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(o.text || '');
  list = [...list].sort((a, b) => (east ? b.cjk - a.cjk : 0) || fontName(a).localeCompare(fontName(b), lang));
  const r = btn.getBoundingClientRect(),
    up = r.bottom + 400 > innerHeight && r.top > innerHeight - r.bottom;
  shell.openPop(
    btn,
    (box) => {
      const wrap = el('div', 'font-pick'),
        search = el('label', 'new-search font-search'),
        field = el('span', 'fi'),
        input = document.createElement('input'),
        scroll = el('div', 'new-list font-list');
      input.type = 'text';
      input.id = 'fontSearch';
      input.placeholder = T('搜索字体');
      input.spellcheck = false;
      input.autocomplete = 'off';
      field.appendChild(input);
      search.innerHTML = icon('search');
      search.appendChild(field);
      // as tall as the room on the side it opens to allows
      const room = (up ? r.top - 14 : innerHeight - r.bottom - 6) - 8 - 52;
      scroll.style.maxHeight = Math.max(120, Math.min(336, room)) + 'px';
      wrap.append(search, scroll);
      box.appendChild(wrap);
      inkfall(input);
      let rows = [],
        active = -1;
      const row = (label, run, on) => {
        const b = el('button', 'new-row');
        b.type = 'button';
        b.append(label);
        if (on) b.setAttribute('aria-pressed', 'true');
        b.addEventListener('mousedown', (e) => e.preventDefault());
        b.addEventListener('click', () => {
          sound();
          shell.closePop();
          run();
        });
        rows.push(b);
        return b;
      };
      const mark = (center) => {
        rows.forEach((b, i) => b.classList.toggle('on', i === active));
        const b = rows[active] || (center && scroll.querySelector('[aria-pressed="true"]'));
        if (b) b.scrollIntoView({ block: center ? 'center' : 'nearest' });
      };
      const draw = () => {
        const q = input.value.trim().toLowerCase();
        scroll.textContent = '';
        rows = [];
        if (!q) {
          const name = el('span', 'font-n', T(o.first));
          const b = row(name, () => o.pick(null), o.firstOn);
          if (o.firstNote) b.appendChild(el('span', 'new-ext', o.firstNote));
          scroll.append(b, el('i', 'pop-sep'), el('span', 'pop-title', T('本机字体')));
        }
        const now = q
          ? list.filter((f) => [f.name, ...Object.values(f.local || {})].some((n) => n.toLowerCase().includes(q)))
          : list;
        for (const f of now) {
          const name = el('span', 'font-n', fontName(f));
          name.style.fontFamily = cssName(f.name) + ', var(--font-text)';
          scroll.appendChild(row(name, () => o.pick(f), o.isOn(f)));
        }
        if (q && !now.length) scroll.appendChild(el('p', 'new-none', T('未找到匹配的字体。')));
        // with a search, Enter takes the first result at once
        active = q && now.length ? 0 : -1;
        mark(!q);
      };
      input.addEventListener('input', draw);
      input.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          if (!rows.length) return;
          const d = e.key === 'ArrowDown' ? 1 : -1;
          active = active < 0 ? (d > 0 ? 0 : rows.length - 1) : (active + d + rows.length) % rows.length;
          mark();
        } else if (e.key === 'Enter') {
          e.preventDefault();
          if (rows[active]) rows[active].click();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          shell.closePop();
          o.back();
        }
      });
      draw();
      setTimeout(() => input.focus(), 30);
    },
    () => {},
    { up }
  );
}
// A font picked from the list, or Follow Original (null): the page's own fonts as they were before the first pick.
// A face of the computer's without a bold one is drawn heavier with a stroke, as the bold button does it
function pickFont(x, f) {
  if (openMark !== x) return;
  // the first line stays on its baseline, whatever the new face's heights
  const was = (blockLines(x)[0] || {}).y;
  if (f) {
    if (!x.fontPicked) x.auto = { fonts: x.fonts, boldFace: x.boldFace, stroke: x.stroke };
    x.fonts = [f.name];
    x.boldFace = f.bold;
    x.stroke = x.bold && !f.bold ? x.size * 0.03 : 0;
    x.fontPicked = true;
  } else if (x.fontPicked) {
    Object.assign(x, x.auto);
    x.fontPicked = false;
  }
  const now = (blockLines(x)[0] || {}).y;
  if (was != null && now != null) x.y += was - now;
  fitBlock();
  drawMarks(openPg);
  drawBlockBar();
  placeBlockBar();
  blockBox.focus();
}
stage.addEventListener('scroll', placeBlockBar, { passive: true });
let hoverBlock = null,
  openMark = null,
  openPg = null,
  openWas = '',
  openNew = false;
const blockBox = document.createElement('textarea');
blockBox.className = 'block-edit';
// one row to start with: the height follows the words (fitBlock), and a textarea's own two rows left a line on its own
// an empty second one
blockBox.rows = 1;
blockBox.id = 'blockText';
blockBox.spellcheck = false;
// How wide a line on its own wants to be: its longest line unbroken, from where it starts to the page's right margin (the
// page's left one, read from its paragraphs), and never narrower than it was
function lineWidth(x, pg) {
  Object.assign(meter.style, { ...editStyle(x), width: 'max-content', whiteSpace: 'pre', textIndent: '0px' });
  meter.textContent = x.text || ' ';
  document.body.appendChild(meter);
  const want = Math.ceil(meter.getBoundingClientRect().width) + 1;
  meter.style.whiteSpace = '';
  meter.remove();
  const left = pg.blocks && pg.blocks.length ? Math.min(...pg.blocks.map((b) => b.x)) : 36,
    room = pg.w - Math.max(left, 18) - x.x;
  return Math.max(x.w0, Math.min(want, room));
}
function fitBlock() {
  const x = openMark;
  if (!x) return;
  x.text = blockBox.value;
  if (x.one) x.w = lineWidth(x, openPg);
  Object.assign(blockBox.style, {
    left: x.x + 'px',
    top: x.y + 'px',
    width: x.w + 2 + 'px',
    ...editStyle(x),
    color: x.color,
    height: 'auto',
  });
  blockBox.style.height = blockBox.scrollHeight + 'px';
  x.text = blockBox.value;
  x.h = Math.max(x.lh, blockBox.scrollHeight);
}
const blockSig = (x) => JSON.stringify([x.text, x.size, x.bold, x.color, x.x, x.y, x.fonts]);
function openBlock(pg, src) {
  hoverBlock = null;
  finishBlock();
  openNew = src.t !== 'edit' && !editMark(pg, src.id);
  openMark = markFor(pg, src);
  openPg = pg;
  openWas = openNew ? '' : blockSig(openMark);
  if (openNew) openWas = blockSig(openMark);
  blockBox.value = openMark.text;
  pg.inner.appendChild(blockBox);
  fitBlock();
  drawMarks(pg);
  drawBlockBar();
  placeBlockBar();
  blockBar.classList.add('on');
  const x = openMark;
  styleMark(pg, x).then((changed) => {
    if (!changed || openMark !== x) return;
    // the paragraph as it really was is where an unchanged one starts from
    if (openNew) openWas = blockSig(x);
    fitBlock();
    drawMarks(pg);
    drawBlockBar();
    placeBlockBar();
  });
  setTimeout(() => {
    blockBox.focus();
    blockBox.setSelectionRange(blockBox.value.length, blockBox.value.length);
  }, 20);
}
function finishBlock() {
  if (!openMark) return;
  const x = openMark,
    pg = openPg,
    same = blockSig(x) === openWas,
    isNew = openNew;
  fitBlock();
  if (document.getElementById('fontSearch')) shell.closePop();
  openMark = null;
  openPg = null;
  blockBox.remove();
  blockBar.classList.remove('on');
  if (same && isNew) pg.marks = pg.marks.filter((y) => y !== x);
  drawMarks(pg);
  if (!same) commit();
}
blockBox.addEventListener('input', () => {
  fitBlock();
  placeBlockBar();
});
blockBox.addEventListener('keydown', (e) => {
  e.stopPropagation();
  if (e.key === 'Escape') {
    e.preventDefault();
    finishBlock();
  }
});
const brush = { color: '#B3261E', size: 2, erase: false },
  words = { color: INK, size: 12, bold: false, font: null };
// the marks made on words, and the colour each was last given
const inks = { hl: 'green', under: 'red', strike: 'red' };
let hlKind = 'hl',
  signature = null,
  // the colour new redactions get: the last one chosen, kept from one session to the next
  redactColor = keptColour(store.get('dotany-pdf-redact'), INK),
  // the colour the redaction panel shows
  redactShown = null;
try {
  signature = JSON.parse(store.get('dotany-pdf-sign') || 'null');
} catch {
  signature = null;
}
function pick(pg, m) {
  if (!m) hideSelBar();
  const was = picked && picked.pg;
  picked = m ? { pg, m } : null;
  if (was && was !== pg) drawMarks(was);
  if (pg) drawMarks(pg);
  // the redaction panel shows the picked box's colour, or the one new boxes get
  if (tool === 'redact' && redactShown !== (m && m.t === 'redact' ? keptColour(m.color, INK) : redactColor))
    renderPanel();
  // the rectangle's panel is about the picked one, or the next one drawn
  if (tool === 'box' && boxShown !== (m && m.t === 'box' ? m : null)) renderPanel();
}
function removePicked() {
  if (!picked) return;
  const { pg, m } = picked;
  pg.marks = pg.marks.filter((x) => x !== m);
  picked = null;
  drawMarks(pg);
  commit();
  if (tool) renderPanel();
}

/** A mark is pressed at `p`: it is picked, and moves with the pointer, or grows by its corner. */
function holdMark(e, pg, m, p) {
  hideSelBar();
  const was = picked && picked.m === m;
  pick(pg, m);
  if (tool) renderPanel();
  const b = boxOf(m),
    // a rectangle is pulled by its sides once it is picked; the press that picks it moves it
    sides = m.t === 'box' && was ? gripOf(m, p, GRIP / zFor(pg)) : {},
    corner = (m.t === 'sign' || m.t === 'redact') && p.x > b.x + b.w - 7 && p.y > b.y + b.h - 7;
  drag = {
    t: corner || Object.keys(sides).length ? 'size' : 'move',
    sides,
    pg,
    m,
    sx: p.x,
    sy: p.y,
    ox: m.x,
    oy: m.y,
    ow: m.w,
    oh: m.h,
    line: m.t === 'brush' && { pts: m.pts, edge: m.edge },
    moved: false,
    was,
  };
  list.setPointerCapture(e.pointerId);
}
list.addEventListener('pointerdown', (e) => {
  // a pen's eraser end reports button 5: with the brush it erases, as the panel's eraser does
  const penErase = tool === 'brush' && e.pointerType === 'pen' && e.button === 5;
  if ((e.button && !penErase) || pagesMode) return;
  if (e.target.closest('.fld, .fld-c, .lnk, .txt-edit')) return;
  const pg = pageAt(e);
  if (editing) finishEdit();
  if (e.target === blockBox) return;
  if (tool === 'edit') {
    finishBlock();
    if (!pg) {
      pick(null);
      return;
    }
    e.preventDefault();
    const q = toPage(pg, e.clientX, e.clientY),
      on = markUnder(pg, q);
    if (on) {
      holdMark(e, pg, on, q);
      return;
    }
    pick(null);
    const src = blockAt(pg, q);
    if (src) {
      drag = { t: 'block', pg, src, m: null, sx: q.x, sy: q.y, ox: src.x, oy: src.y, moved: false };
      list.setPointerCapture(e.pointerId);
    }
    return;
  }
  if (tool === 'capture') {
    if (!pg) return;
    e.preventDefault();
    const q = toPage(pg, e.clientX, e.clientY);
    drag = { t: 'capture', pg, sx: q.x, sy: q.y, moved: false, cx: e.clientX, cy: e.clientY };
    list.setPointerCapture(e.pointerId);
    return;
  }
  if (!pg) {
    pick(null);
    return;
  }
  const p = toPage(pg, e.clientX, e.clientY),
    hit =
      !tool || tool === 'number'
        ? markUnder(pg, p)
        : ['text', 'sign', 'redact', 'box'].includes(tool)
          ? markAt(pg, p, [tool])
          : null;
  if (hit) {
    e.preventDefault();
    holdMark(e, pg, hit, p);
    return;
  }
  pick(null);
  if (tool === 'brush' && (brush.erase || penErase)) {
    e.preventDefault();
    drag = { t: 'erase', gone: eraseAt(pg, e.clientX, e.clientY) };
    list.setPointerCapture(e.pointerId);
  } else if (tool === 'brush') {
    e.preventDefault();
    const s = inkBegin(p.x, p.y, e.timeStamp);
    const m = { t: 'brush', color: brush.color, size: brush.size, pts: s.pts, w: s.w };
    pg.marks.push(m);
    drag = { t: 'brush', pg, m, s };
    drawMarks(pg);
    list.setPointerCapture(e.pointerId);
  } else if (tool === 'redact') {
    e.preventDefault();
    const m = { t: 'redact', x: p.x, y: p.y, w: 0, h: 0, color: redactColor };
    pg.marks.push(m);
    drag = { t: 'redact', pg, m, sx: p.x, sy: p.y };
    list.setPointerCapture(e.pointerId);
  } else if (tool === 'box') {
    e.preventDefault();
    const m = { t: 'box', x: p.x, y: p.y, w: 0, h: 0, ...boxNow };
    pg.marks.push(m);
    drag = { t: 'box', pg, m, sx: p.x, sy: p.y };
    list.setPointerCapture(e.pointerId);
  } else if (tool === 'text') {
    e.preventDefault();
    startEdit(
      pg,
      {
        t: 'text',
        x: p.x,
        y: p.y - words.size * 0.6,
        words: '',
        color: words.color,
        size: words.size,
        bold: words.bold,
      },
      true
    );
  } else if (tool === 'sign') {
    e.preventDefault();
    if (!signature) {
      say('请先绘制签名。');
      return;
    }
    const w = 130,
      h = (w * signature.h) / signature.w,
      m = { t: 'sign', x: p.x - w / 2, y: p.y - h / 2, w, h, sig: signature };
    pg.marks.push(m);
    pick(pg, m);
    commit();
    drag = { t: 'move', pg, m, sx: p.x, sy: p.y, ox: m.x, oy: m.y, moved: true };
    list.setPointerCapture(e.pointerId);
    renderPanel();
  }
});
list.addEventListener('pointermove', (e) => {
  if (tool === 'brush') {
    const erasing = brush.erase || (drag && drag.t === 'erase');
    ring.classList.add('on');
    ring.style.left = e.clientX + 'px';
    ring.style.top = e.clientY + 'px';
    ring.style.width = ring.style.height = (erasing ? ERASER : Math.max(4, brush.size * zoom)) + 'px';
  }
  if (drag && drag.t === 'erase') {
    // every point the pointer passed, so a quick swipe misses nothing between two moves
    const all = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
    for (const c of all.length ? all : [e]) {
      const pg = pageUnder(c.clientX, c.clientY);
      if (pg) drag.gone += eraseAt(pg, c.clientX, c.clientY);
    }
    return;
  }
  if (!drag && tool === 'edit') {
    const pg = pageAt(e),
      q = pg && toPage(pg, e.clientX, e.clientY),
      on = pg && markUnder(pg, q),
      now = pg && !on ? blockAt(pg, q) : null,
      was = hoverBlock;
    // a note is written at a press, as a paragraph is
    stage.classList.toggle('over-mark', !!on && on.t !== 'text');
    if (!was || was.src !== now) {
      hoverBlock = now ? { pg, src: now } : null;
      if (was) drawMarks(was.pg);
      if (now && (!was || was.pg !== pg)) drawMarks(pg);
      else if (now) drawMarks(pg);
    }
    return;
  }
  if (!drag && tool === 'box') {
    // over the picked one's sides the pointer says which way they go; over any other, that it can be taken
    const pg = pageAt(e),
      q = pg && toPage(pg, e.clientX, e.clientY),
      g = pg && picked && picked.pg === pg && picked.m.t === 'box' ? gripOf(picked.m, q, GRIP / zFor(pg)) : {};
    if (!picking) stage.style.cursor = gripCursor(g, pg ? pg.rot : 0) || (pg && markAt(pg, q, ['box']) ? 'move' : '');
    return;
  }
  if (!drag) {
    const pg = pageAt(e);
    if (pg && !tool && !pagesMode) {
      const p = toPage(pg, e.clientX, e.clientY);
      stage.classList.toggle('over-mark', !!markUnder(pg, p));
    }
    return;
  }
  const p = toPage(drag.pg, e.clientX, e.clientY),
    m = drag.m;
  if (drag.t === 'capture') {
    if (!drag.moved && Math.hypot(e.clientX - drag.cx, e.clientY - drag.cy) < 4) return;
    if (!drag.moved) hideSelBar();
    drag.moved = true;
    const was = capture && capture.pg;
    const r = captureRect({ x: drag.sx, y: drag.sy }, p, drag.pg.w, drag.pg.h);
    capture = r ? { pg: drag.pg, ...r } : null;
    if (was && was !== drag.pg) drawMarks(was);
    drawMarks(drag.pg);
    return;
  }
  if (drag.t === 'block') {
    if (!drag.moved && Math.hypot(p.x - drag.sx, p.y - drag.sy) < 4) return;
    drag.moved = true;
    hoverBlock = null;
    if (!drag.m) {
      drag.m = markFor(drag.pg, drag.src);
      drag.ox = drag.m.x;
      drag.oy = drag.m.y;
      // a paragraph moved without being opened is written back in its own fonts too
      const moved = drag.m,
        on = drag.pg;
      styleMark(on, moved).then((changed) => changed && drawMarks(on));
    }
    drag.m.x = drag.ox + p.x - drag.sx;
    drag.m.y = drag.oy + p.y - drag.sy;
    drawMarks(drag.pg);
    return;
  }
  if (drag.t === 'brush') {
    // every point the pointer reported since the last move: a pen reports many more than the screen draws
    const all = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
    for (const c of all.length ? all : [e]) {
      const q = toPage(drag.pg, c.clientX, c.clientY);
      inkFollow(drag.s, q.x, q.y, c.timeStamp, pressureOf(c), zoom);
    }
  } else if (drag.t === 'redact') {
    m.x = Math.min(p.x, drag.sx);
    m.y = Math.min(p.y, drag.sy);
    m.w = Math.abs(p.x - drag.sx);
    m.h = Math.abs(p.y - drag.sy);
  } else if (drag.t === 'box') Object.assign(m, boxDrawn({ x: drag.sx, y: drag.sy }, p, e.shiftKey));
  else if (drag.t === 'move') {
    const dx = p.x - drag.sx,
      dy = p.y - drag.sy;
    // a hand that shakes a little as it clicks hasn't moved anything
    if (!drag.moved && Math.hypot(dx, dy) * zFor(drag.pg) < 4) return;
    if (drag.line) {
      const by = (a) => a && a.map((v, i) => v + (i % 2 ? dy : dx));
      m.pts = by(drag.line.pts);
      if (m.edge) m.edge = by(drag.line.edge);
    } else {
      m.x = drag.ox + dx;
      m.y = drag.oy + dy;
    }
    drag.moved = true;
  } else if (drag.t === 'size' && m.t === 'box') {
    const was = { x: drag.ox, y: drag.oy, w: drag.ow, h: drag.oh };
    Object.assign(m, pulled(was, drag.sides, p.x - drag.sx, p.y - drag.sy));
    drag.moved = true;
  } else if (drag.t === 'size') {
    const k = m.t === 'sign' ? m.h / m.w : 0;
    m.w = Math.max(12, drag.ow + p.x - drag.sx);
    m.h = k ? m.w * k : Math.max(6, drag.oh + p.y - drag.sy);
    drag.moved = true;
  }
  drawMarks(drag.pg);
});
list.addEventListener('pointerleave', () => ring.classList.remove('on'));
function endDrag(e) {
  if (!drag) return;
  const d = drag;
  drag = null;
  if (d.t === 'erase') {
    if (d.gone) commit();
    return;
  }
  if (d.t === 'capture') {
    // a click inside the rectangle brings its choices back; anywhere else lets it go
    const p = e ? toPage(d.pg, e.clientX, e.clientY) : null,
      inside =
        p
        && capture
        && capture.pg === d.pg
        && p.x >= capture.x
        && p.x <= capture.x + capture.w
        && p.y >= capture.y
        && p.y <= capture.y + capture.h;
    if (d.moved || inside) offerCapture();
    else clearCapture();
    return;
  }
  if (d.t === 'move' && !d.moved && d.m.t === 'redact' && e) {
    showSelBar(e.clientX, e.clientY, [['redactDelete', 'trash', '删除', () => removePicked()]]);
    return;
  }
  if (d.t === 'block') {
    if (d.moved) commit();
    else openBlock(d.pg, d.src);
    return;
  }
  if (d.t === 'brush') {
    inkFinish(d.s, d.m.size);
    drawMarks(d.pg);
    commit();
  } else if (d.t === 'box') {
    // it stays picked: its panel is still about it, and its sides can be pulled right away
    if (d.m.w < 4 || d.m.h < 4) {
      d.pg.marks = d.pg.marks.filter((x) => x !== d.m);
      drawMarks(d.pg);
    } else {
      commit();
      pick(d.pg, d.m);
    }
  } else if (d.t === 'redact') {
    if (d.m.w < 4 || d.m.h < 4) {
      d.pg.marks = d.pg.marks.filter((x) => x !== d.m);
      drawMarks(d.pg);
    } else commit();
  } else if (d.moved) commit();
  else if (d.m.t === 'text' && (tool || d.was)) {
    writeNote(d.pg, d.m);
    if (tool === 'edit') markBar(d.pg, d.m);
  } else if (!tool || tool === 'edit' || tool === 'number') markBar(d.pg, d.m);
}
function writeNote(pg, m) {
  pick(null);
  startEdit(pg, m, false);
}
/** What can be done with a stroke, a note or a signature, over it: its colour, a note's words, Delete. */
function markBar(pg, m) {
  const b = boxOf(m),
    // the page may be turned: its corners on screen, not the box's own top
    at = [0, 1, 2, 3].map((i) => toScreen(pg, b.x + (i % 2) * b.w, b.y + (i > 1) * b.h)),
    [xs, ys] = [at.map((c) => c.x), at.map((c) => c.y)];
  showSelBar(
    (Math.min(...xs) + Math.max(...xs)) / 2,
    Math.min(...ys),
    [
      ...(m.t === 'text' && editing !== m ? [['markWrite', 'edit', '编辑', () => writeNote(pg, m)]] : []),
      // a rectangle's line and filling are its tool's panel
      ...(m.t === 'box'
        ? [
            [
              'markBox',
              'box',
              '编辑',
              () => {
                setTool('box');
                pick(pg, m);
              },
            ],
          ]
        : []),
      [
        'selDelete',
        'trash',
        '删除',
        () => {
          if (editing === m) {
            editIn.value = '';
            finishEdit();
          } else removePicked();
        },
      ],
    ],
    null,
    m.t === 'sign'
      ? null
      : colourDots(
          SWATCHES.map((v) => [v, v]),
          m.t === 'box' ? m.stroke || m.fill : m.color,
          (v) => {
            if (m.t === 'box') m[m.stroke ? 'stroke' : 'fill'] = v;
            else m.color = v;
            if (editing === m) syncEditStyle();
            else {
              drawMarks(pg);
              commit();
            }
          }
        )
  );
}
list.addEventListener('pointerup', endDrag);
list.addEventListener('pointercancel', endDrag);

// words on the page: typed in place, with the family's caret
const editBox = el('div', 'txt-edit'),
  editIn = document.createElement('input');
editIn.type = 'text';
editIn.id = 'markText';
editIn.spellcheck = false;
editIn.autocomplete = 'off';
editBox.appendChild(editIn);
inkfall(editIn);
let editIsNew = false,
  // the note as it was before it was opened
  editWas = '';
function fitEdit() {
  const m = editing;
  textMeter.font = `${m.bold ? 700 : 400} ${m.size}px ${noteFace(m)}`;
  editBox.style.width = Math.ceil(textMeter.measureText(editIn.value || ' ').width) + 6 + 'px';
}
function syncEditStyle() {
  const m = editing;
  if (!m) return;
  Object.assign(editBox.style, {
    left: m.x + 'px',
    top: m.y + 'px',
    fontSize: m.size + 'px',
    fontWeight: m.bold ? 700 : 400,
    fontFamily: noteFace(m),
    color: m.color,
  });
  // black words are light on the dark paper, as the note is once written
  editBox.dataset.ink = m.color;
  fitEdit();
}
function startEdit(pg, m, isNew) {
  editing = m;
  editingPg = pg;
  editIsNew = isNew;
  editWas = JSON.stringify(m);
  if (isNew) pg.marks.push(m);
  editIn.value = m.words;
  pg.inner.appendChild(editBox);
  syncEditStyle();
  drawMarks(pg);
  setTimeout(() => {
    editIn.focus();
    editIn.select();
  }, 20);
}
function finishEdit() {
  if (!editing) return;
  const m = editing,
    pg = editingPg,
    now = editIn.value.trim();
  editing = null;
  editingPg = null;
  editBox.remove();
  if (!now) pg.marks = pg.marks.filter((x) => x !== m);
  else m.words = now;
  drawMarks(pg);
  // its colour, size and font can be changed while it is open, too
  if (editIsNew ? now : !now || editWas !== JSON.stringify(m)) commit();
}
editIn.addEventListener('input', fitEdit);
editIn.addEventListener('keydown', (e) => {
  e.stopPropagation();
  if (e.key === 'Enter' || e.key === 'Escape') {
    e.preventDefault();
    finishEdit();
    hideSelBar();
  }
});
editIn.addEventListener('blur', () =>
  setTimeout(() => {
    if (document.activeElement !== editIn) finishEdit();
  }, 0)
);

// ---------- selecting text: a small sheet appears only when there is something to do ----------
// `spans`: the pieces of text the range runs through, when they are known. A rectangle of words that run down or up the
// page, or upside down, has a fifth number: the turn, 90, 270 or 180
function textRects(range, pg, spans = pg.tl.querySelectorAll('span:not(.markedContent)')) {
  const out = [];
  for (const s of spans) {
    if (!range.intersectsNode(s) || !s.firstChild) continue;
    // PDF.js turns a piece whose words don't run across the page with its transform
    const deg = /rotate\(([-\d.e]+)deg\)/.exec(s.style.transform),
      near = deg ? Math.round(deg[1] / 90) * 90 : 0,
      turn = deg && Math.abs(deg[1] - near) < 1 ? (near + 360) % 360 : 0;
    const r = document.createRange();
    r.selectNodeContents(s);
    if (range.compareBoundaryPoints(Range.START_TO_START, r) > 0) r.setStart(range.startContainer, range.startOffset);
    if (range.compareBoundaryPoints(Range.END_TO_END, r) < 0) r.setEnd(range.endContainer, range.endOffset);
    for (const c of r.getClientRects()) {
      if (c.width < 0.5) continue;
      const a = toPage(pg, c.left, c.top),
        b = toPage(pg, c.right, c.bottom),
        x = Math.min(a.x, b.x),
        y = Math.min(a.y, b.y),
        w = Math.abs(b.x - a.x),
        h = Math.abs(b.y - a.y),
        last = out[out.length - 1];
      if (turn) {
        // one piece after another along the same line, whichever way it runs
        const a = turn % 180 ? 1 : 0,
          b = 1 - a,
          box = [x, y, w, h];
        const same = last && last[4] === turn && Math.abs(last[b] - box[b]) < box[b + 2] * 0.5;
        if (same && box[a] - last[a] - last[a + 2] < box[b + 2] && last[a] - box[a] - box[a + 2] < box[b + 2]) {
          for (const i of [a, b]) {
            const end = Math.max(last[i] + last[i + 2], box[i] + box[i + 2]);
            last[i] = Math.min(last[i], box[i]);
            last[i + 2] = end - last[i];
          }
        } else out.push([...box, turn]);
      } else if (last && !last[4] && Math.abs(last[1] - y) < h * 0.5 && x - (last[0] + last[2]) < h) {
        const end = Math.max(last[0] + last[2], x + w);
        last[1] = Math.min(last[1], y);
        last[3] = Math.max(last[3], h);
        last[2] = end - last[0];
      } else out.push([x, y, w, h]);
    }
  }
  return out;
}
function selected() {
  const s = getSelection();
  if (!s.rangeCount || s.isCollapsed) return null;
  const r = s.getRangeAt(0);
  if (!list.contains(r.commonAncestorContainer) || !s.toString().trim()) return null;
  return { s, r, text: s.toString() };
}
function highlightSelection(kind = hlKind) {
  const got = selected();
  if (!got) return false;
  if (!rights.annotate) {
    got.s.removeAllRanges();
    return false;
  }
  let any = false;
  pages.forEach((pg) => {
    if (!got.r.intersectsNode(pg.tl)) return;
    const rects = textRects(got.r, pg);
    if (rects.length) {
      // the same kind on the same words again: the new one takes the old one's place
      pg.marks = pg.marks.filter((m) => m.t !== 'hl' || (m.kind || 'hl') !== kind || !within(m.rects, rects));
      const m = { t: 'hl', kind, color: inks[kind], rects };
      pg.marks.push(m);
      fresh.add(m);
      drawMarks(pg);
      fresh.delete(m);
      any = true;
    }
  });
  got.s.removeAllRanges();
  hideSelBar();
  if (any) commit();
  return any;
}
const hideSelBar = () => {
  selBar.classList.remove('on');
};
let selNow = new Map();
function paintSel(pg) {
  const g = pg.selG || (pg.selG = document.createElementNS(svgNS, 'g'));
  g.textContent = '';
  (selNow.get(pg) || []).forEach((r) =>
    svgEl('rect', { x: r[0], y: r[1], width: r[2], height: r[3], class: 'm-sel' }, g)
  );
  pg.svg.appendChild(g);
}
document.addEventListener('selectionchange', () => {
  const got = selected(),
    was = selNow;
  selNow = new Map();
  if (got)
    pages.forEach((pg) => {
      if (got.r.intersectsNode(pg.tl)) {
        const rects = textRects(got.r, pg);
        if (rects.length) selNow.set(pg, rects);
      }
    });
  new Set([...was.keys(), ...selNow.keys()]).forEach(paintSel);
});
function showSelBar(x, y, items, address, lead) {
  selBar.textContent = '';
  if (lead) selBar.append(lead, el('i', 'sep'));
  // a link's address, before what can be done with it
  if (address) {
    const a = el('span', 'sel-addr dyn', address);
    a.title = address;
    selBar.appendChild(a);
  }
  items.forEach((item) => {
    if (item === 'sep') {
      selBar.append(el('i', 'sep'));
      return;
    }
    const [id, n, label, run] = item,
      b = el('button', 'tb');
    b.type = 'button';
    b.id = id;
    b.innerHTML = icon(n) + `<span class="lab">${T(label)}</span>`;
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', () => {
      sound();
      run();
      hideSelBar();
    });
    selBar.appendChild(b);
  });
  if (!selBar.querySelector('button')) return;
  const w = selBar.offsetWidth,
    h = selBar.offsetHeight;
  selBar.style.left = clamp(x - w / 2, 8, innerWidth - w - 8) + 'px';
  selBar.style.top = clamp(y - h - 8, topGap() - 8, innerHeight - h - 8) + 'px';
  selBar.classList.add('on');
}
/** The top, on screen, of the marked line of words under the pointer. */
function topOf(pg, m, e) {
  const p = toPage(pg, e.clientX, e.clientY),
    r = m.rects.find((q) => acrossOf(q, p.x, p.y) >= 0 && acrossOf(q, p.x, p.y) <= 1.2) || m.rects[0];
  return Math.min(toScreen(pg, r[0], r[1]).y, toScreen(pg, r[0] + r[2], r[1] + r[3]).y);
}
// a mark's own colours, before what else its bar does. `colours`: [name, CSS colour] each
function colourDots(colours, cur, pick) {
  const row = el('div', 'sw-row');
  colours.forEach(([k, v]) => {
    const b = el('button', 'swatch');
    b.type = 'button';
    b.dataset.c = k;
    b.style.setProperty('--c', v);
    b.setAttribute('aria-label', k);
    b.setAttribute('aria-pressed', String(k === cur));
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', () => {
      if (cur === k) return;
      sound();
      cur = k;
      row.querySelectorAll('.swatch').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      pick(k);
    });
    row.appendChild(b);
  });
  return row;
}
// http and https only: nothing else a file names is ever opened (the Rust side checks again, links.rs)
function offerLink(url, l) {
  const r = l.getBoundingClientRect();
  showSelBar(
    r.left + r.width / 2,
    r.top,
    [['linkOpen', 'external', '打开', () => own.openWebLink(url.trim())]],
    url.trim()
  );
}
addEventListener('pointerup', (e) => {
  // a click on a web link opens its bar: the click comes after this
  if (pagesMode || selBar.contains(e.target) || !pages.length || (e.target.closest && e.target.closest('.lnk.web')))
    return;
  setTimeout(() => {
    // the bar over a mark just pressed, or over the note being written
    if (picked || editing || tool === 'capture') return;
    const got = selected();
    if (got) {
      if (tool === 'hl') {
        highlightSelection();
        return;
      }
      if (tool) return;
      const c = got.r.getBoundingClientRect();
      showSelBar(c.left + c.width / 2, c.top, [
        ...(rights.copy
          ? [
              [
                'selCopy',
                'copy',
                // to the clipboard is 拷贝 on a Chinese Mac
                os({ windows: '复制', mac: '拷贝' }),
                () => {
                  copyText(got.text);
                  got.s.removeAllRanges();
                },
              ],
            ]
          : []),
        ...(rights.annotate
          ? [
              ...(rights.copy ? ['sep'] : []),
              ['selHl', 'highlight', '高亮', () => highlightSelection('hl')],
              ['selUnder', 'underline', '下划线', () => highlightSelection('under')],
              ['selStrike', 'strike', '删除线', () => highlightSelection('strike')],
            ]
          : []),
      ]);
      return;
    }
    const pg = stage.contains(e.target) ? pageAt(e) : null;
    // with the highlighter in hand too: a click on a highlight, with no words chosen, is about that highlight
    const m = pg && (!tool || tool === 'hl') ? hlAt(pg, toPage(pg, e.clientX, e.clientY)) : null;
    if (m && rights.annotate)
      showSelBar(
        e.clientX,
        topOf(pg, m, e),
        [
          [
            'selDelete',
            'trash',
            '删除',
            () => {
              pg.marks = pg.marks.filter((x) => x !== m);
              drawMarks(pg);
              commit();
            },
          ],
        ],
        null,
        colourDots(Object.entries(HL), m.color, (k) => {
          // the next of its kind is made in it too
          m.color = inks[m.kind || 'hl'] = k;
          drawMarks(pg);
          commit();
          if (tool === 'hl') renderPanel();
        })
      );
    else if (!selBar.contains(e.target)) hideSelBar();
  }, 0);
});
async function copyText(t) {
  if (!rights.copy) return;
  try {
    await navigator.clipboard.writeText(t);
  } catch {
    const a = document.createElement('textarea');
    a.value = t;
    document.body.appendChild(a);
    a.select();
    document.execCommand('copy');
    a.remove();
  }
}

// ---------- the snapshot: a rectangle of a page, to the clipboard or to a PNG ----------
// It is drawn as the page is, with the marks on it, in the day's colours (as the file prints), at 300 dots to the inch
// or the screen's own sharpness when zoomed in further (region.js captureScale).
// a Chinese Mac has its own word for copying to the clipboard
const COPIED = os({ windows: '已复制', mac: '已拷贝' }),
  COPY_FAILED = os({ windows: '未能复制。', mac: '未能拷贝。' });
// the picture on its way to the Save As card, and the name the card suggests for it
let captureOut = null;
function clearCapture() {
  const was = capture && capture.pg;
  capture = null;
  hideSelBar();
  if (was) drawMarks(was);
}
function offerCapture() {
  const r = capture && capture.pg.svg.querySelector('.m-cap');
  if (!r) return;
  const b = r.getBoundingClientRect();
  showSelBar(b.left + b.width / 2, Math.max(b.top, stage.getBoundingClientRect().top + 8), [
    ['capCopy', 'copy', os({ windows: '复制', mac: '拷贝' }), copyCapture],
    ['capSave', 'saveAs', '另存为…', saveCapture],
  ]);
}
async function capturePng(c) {
  const pic = await pagePicture(c.pg, captureScale(c.w, c.h, zoom, devicePixelRatio), { clip: c }),
    blob = await blobOf(pic, 'image/png');
  pic.width = pic.height = 0;
  return blob;
}
function copyCapture() {
  if (!capture || !rights.copy) return;
  const png = capturePng(capture);
  clearCapture();
  // the clipboard is asked at once, while the click still counts as the person's; the picture follows when it is drawn
  navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]).then(
    () => say(COPIED),
    () => say(COPY_FAILED)
  );
}
async function saveCapture() {
  if (!capture || !rights.copy) return;
  const c = capture,
    n = pages.indexOf(c.pg) + 1;
  const bytes = new Uint8Array(await (await capturePng(c)).arrayBuffer());
  captureOut = { bytes, name: fileName.replace(/\.[^.]+$/, '') + T(' 第{range}页', { range: String(n) }) + '.png' };
  shell.openSaveAs(document.getElementById('saveAs'));
}

// ---------- the eyedropper: the next click on a page gives that pixel's colour to the custom colour ----------
// Read from the page's canvas, as drawn by day; at night (or before the page is drawn) that spot is drawn by day first,
// so the colour taken is the file's own and not the night's.
let picking = null;
function startPicking(done) {
  stopPicking();
  picking = done;
  stage.style.cursor = pickCursor();
  root.classList.add('eyedrop');
}
function stopPicking(c = null) {
  if (!picking) return;
  const done = picking;
  picking = null;
  stage.style.cursor = '';
  root.classList.remove('eyedrop');
  done(c);
}
let pickCursorCss = '';
// Lucide's pipette, dark with a light edge so it shows on any page, its tip where the colour is read
function pickCursor() {
  if (pickCursorCss) return pickCursorCss;
  const draw = (stroke, width) =>
    `<g fill="none" stroke="${stroke}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round">${LUCIDE.pipette}</g>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">${draw('#FFFFFF', 4)}${draw(INK, 1.75)}</svg>`;
  pickCursorCss = `url("data:image/svg+xml,${encodeURIComponent(svg)}") 2 22, crosshair`;
  return pickCursorCss;
}
async function colourAt(pg, p) {
  const c = pg.canvas;
  if (c && pg.canvasKey !== 'dim') {
    const at = canvasSpot(c, pg.w, pg.h, p),
      got = pixelHex(c, at.x, at.y);
    if (got) return got;
  }
  const spot = { x: clamp(p.x - 0.5, 0, pg.w - 1), y: clamp(p.y - 0.5, 0, pg.h - 1), w: 1, h: 1 },
    pic = await pagePicture(pg, 4, { clip: spot, upright: true }),
    got = pixelHex(pic, pic.width / 2, pic.height / 2);
  pic.width = pic.height = 0;
  return got;
}
// first, before anything else a click on a page would start
list.addEventListener(
  'pointerdown',
  async (e) => {
    if (!picking) return;
    e.preventDefault();
    e.stopPropagation();
    const pg = pageAt(e) || pageUnder(e.clientX, e.clientY);
    if (!pg) return;
    const got = await colourAt(pg, toPage(pg, e.clientX, e.clientY));
    if (got) stopPicking(got);
  },
  true
);

// a file that says it mustn't be copied isn't, by any keyboard either
document.addEventListener('copy', (e) => {
  if (opened && !rights.copy && list.contains(e.target)) e.preventDefault();
});

// ---------- undo: one list for everything that changes the file ----------
let history = [],
  hAt = 0,
  savedSnap = null;
const snap = () => ({
  order: pages.slice(),
  rots: pages.map((p) => p.rot),
  marks: pages.map((p) => (p.marks.length ? structuredClone(p.marks.filter((m) => m !== editing)) : [])),
  vals: { ...values },
  // the bookmarks' list is never changed in place (bookmarks.js), so the list itself is the snapshot
  book: outline,
  // never changed in place either
  numbers,
});
function commit() {
  history = history.slice(0, hAt + 1);
  history.push(snap());
  hAt = history.length - 1;
  // pages put in, taken out or moved are numbered as they now stand
  syncNumbers();
  syncHist();
  syncCount();
  syncBookRows();
  shell.changed();
}
function restore(s) {
  hideSelBar();
  const change = () => {
    pages = s.order.slice();
    pages.forEach((p, i) => {
      p.rot = s.rots[i];
      p.marks = structuredClone(s.marks[i]);
    });
    values = { ...s.vals };
    numbers = s.numbers;
    picked = null;
    // a page turned back may be wider or narrower than it was
    if (!pagesMode && fitted) zoom = fitZ();
    setList();
    pages.forEach((p) => {
      drawMarks(p);
      p.fields.forEach((f) => f.set(values[f.key]));
    });
    pickedPages = new Set([...pickedPages].filter((p) => pages.includes(p)));
    syncPicked();
    nowAt = clamp(nowAt, 0, pages.length - 1);
    syncPageNo();
  };
  if (pagesMode) flip(change, MOVE);
  else change();
  syncPct();
  if (tool === 'number' || tool === 'box') renderPanel();
  if (s.book !== outline) {
    outline = s.book;
    bmShut = shutIn(outline, bmShut);
    drawToc();
  } else syncBookRows();
  syncHist();
  syncCount();
  shell.changed();
}
function undo() {
  if (editing) finishEdit();
  finishBlock();
  if (hAt > 0) {
    hAt--;
    restore(history[hAt]);
  }
}
function redo() {
  if (hAt < history.length - 1) {
    hAt++;
    restore(history[hAt]);
  }
}
function syncHist() {
  undoBtn.disabled = hAt <= 0;
  redoBtn.disabled = hAt >= history.length - 1;
  // the eraser's 清除全部笔迹 while its panel is open: only while there is a stroke to clear (an undo can bring some back)
  const clear = document.getElementById('brushClear');
  if (clear) clear.disabled = !pages.some((p) => p.marks.some((m) => m.t === 'brush'));
}
const dirty = () => opened && history[hAt] !== savedSnap;
/** What's still being typed goes into the file before closing asks about unsaved work and before Save As: a form
 *  field's text is taken on its change event, which leaving the field fires at once; a note or a text box being
 *  written is finished outright, since a note's own blur handler waits a tick. (The top bar's and the window's buttons
 *  don't take the focus, so the field is still focused when they're clicked.) */
function settleTyping() {
  const a = document.activeElement;
  if (a && a !== document.body && typeof a.blur === 'function') a.blur();
  if (editing) finishEdit();
  finishBlock();
}

// ---------- the pages view: the same sheets of paper draw back into a grid ----------
const settleFlip = () => requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove('flip-out')));
function ghostOf(e, r) {
  const g = e.cloneNode(true);
  g.classList.add('pg-ghost');
  g.style.cssText += `;left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;margin:0`;
  const from = e.querySelectorAll('canvas'),
    to = g.querySelectorAll('canvas');
  from.forEach((c, i) => {
    to[i].width = c.width;
    to[i].height = c.height;
    to[i].getContext('2d').drawImage(c, 0, 0);
  });
  return g;
}
function fadeGhost(g) {
  stage.prepend(g);
  const a = g.animate([{ opacity: 1 }, { opacity: 0 }], MOVE);
  a.onfinish = a.oncancel = () => g.remove();
}
function flip(change, timing, skip, fadeLeavers) {
  const box = stage.getBoundingClientRect(),
    near = (r) => r.bottom > box.top - 60 && r.top < box.bottom + 60;
  const first = new Map(pages.map((p) => [p, p.el.getBoundingClientRect()])),
    tile0 = addTile.getBoundingClientRect();
  const ghosts =
    fadeLeavers && !reduce
      ? new Map(pages.filter((p) => near(first.get(p))).map((p) => [p, ghostOf(p.el, first.get(p))]))
      : null;
  change();
  if (reduce) return;
  const tile1 = addTile.getBoundingClientRect();
  if (pagesMode && tile1.width) {
    if (!tile0.width || Math.abs(tile0.top - tile1.top) > 1) addTile.animate([{ opacity: 0 }, { opacity: 1 }], MOVE);
    else if (tile0.left !== tile1.left)
      addTile.animate([{ transform: `translate(${tile0.left - tile1.left}px, 0)` }, { transform: 'none' }], timing);
  }
  for (const p of pages) {
    if (p === skip) continue;
    const a = first.get(p),
      b = p.el.getBoundingClientRect();
    if (ghosts && !near(b)) {
      if (ghosts.has(p)) fadeGhost(ghosts.get(p));
      continue;
    }
    if (!near(b) && !(a && near(a))) continue;
    if (!a || !near(a)) {
      p.el.animate([{ opacity: 0 }, { opacity: 1 }], timing);
      continue;
    }
    if (Math.abs(a.left - b.left) < 0.5 && Math.abs(a.top - b.top) < 0.5 && Math.abs(a.width - b.width) < 0.5) continue;
    p.el.animate(
      [
        {
          transformOrigin: '0 0',
          transform: `translate(${a.left - b.left}px, ${a.top - b.top}px) scale(${a.width / b.width})`,
        },
        { transformOrigin: '0 0', transform: 'none' },
      ],
      timing
    );
  }
}
// the dock rises the way DotAny Video's does when it starts trimming: taller from the bottom up, the new things fading in
function morphDock(change, timing = GROW) {
  if (reduce) {
    change();
    return;
  }
  pill.getAnimations().forEach((a) => a.cancel());
  const w0 = pill.offsetWidth,
    h0 = pill.offsetHeight;
  change();
  const w1 = pill.offsetWidth,
    h1 = pill.offsetHeight;
  pill.style.overflow = 'hidden';
  const a = pill.animate(
    [
      { width: w0 + 'px', height: h0 + 'px' },
      { width: w1 + 'px', height: h1 + 'px' },
    ],
    timing
  );
  a.onfinish = a.oncancel = () => {
    pill.style.overflow = '';
  };
  [...pill.querySelectorAll('.pages-head, .pill-row > *')].forEach((e) => {
    if (e.offsetParent) e.animate([{ opacity: 0 }, { opacity: 1 }], { ...MOVE, delay: 120, fill: 'backwards' });
  });
}
function enterPages() {
  if (pagesMode || !pages.length) return;
  closeAll();
  setTool('');
  getSelection().removeAllRanges();
  hideSelBar();
  pick(null);
  pagesBtn.setAttribute('aria-pressed', 'true');
  const at = pages[nowAt];
  pickedPages = new Set();
  syncPicked();
  morphDock(() => {
    pagesMode = true;
    root.classList.add('pages-mode');
    syncPadsOnly();
  });
  flip(() => {
    pages.forEach((p) => place(p));
    const r = at.el.offsetTop - stage.clientHeight / 2 + at.el.offsetHeight / 2;
    stage.scrollTop = Math.max(0, r);
  }, GROW);
  settleFlip();
  layoutAll();
}
function leavePages(toPageNo) {
  if (!pagesMode) return;
  pagesBtn.setAttribute('aria-pressed', 'false');
  const at =
    toPageNo != null
      ? toPageNo
      : pages.findIndex((p) => pickedPages.has(p)) >= 0
        ? pages.findIndex((p) => pickedPages.has(p))
        : nowAt;
  nowAt = clamp(at, 0, pages.length - 1);
  syncPageNo();
  root.classList.add('flip-out');
  const tileWas = addTile.getBoundingClientRect(),
    tileGhost = reduce || !tileWas.width ? null : ghostOf(addTile, tileWas);
  morphDock(() => {
    pagesMode = false;
    root.classList.remove('pages-mode');
    syncPadsOnly();
  }, MOVE);
  if (tileGhost) {
    tileGhost.style.display = 'flex';
    fadeGhost(tileGhost);
  }
  if (fitted) zoom = fitZ();
  flip(
    () => {
      pages.forEach((p) => place(p));
      stage.scrollTop = pages[nowAt].el.offsetTop - topGap();
      heldTop = stage.scrollTop;
      heldY = 0;
    },
    MOVE,
    null,
    true
  );
  settleFlip();
  pickedPages = new Set();
  syncPicked();
  layoutAll();
  syncPct();
}
// Set on the two that use them, not on the root: styles.css registers them as not inherited, so the thousands of
// elements in the pages needn't have their styles worked out again
let padsNow = '';
const pads = () => [padL(), padR(), gutter()];
const padsChanged = () => pads().join() !== padsNow;
function syncPadsOnly() {
  const [l, r, g] = pads();
  padsNow = [l, r, g].join();
  for (const e of [stage, dockRow]) {
    e.style.setProperty('--pad-l', l + 'px');
    e.style.setProperty('--pad-r', r + 'px');
    e.style.setProperty('--gut', g + 'px');
  }
}
function syncPicked() {
  pages.forEach((p) => p.el.classList.toggle('on', pickedPages.has(p)));
  const n = pickedPages.size;
  pickInfo.textContent = n ? T('已选 {n} 页', { n }) : T('选择页面');
  [rotL, rotR, delPages].forEach((b) => {
    b.disabled = !n || !rights.assemble;
  });
  extract.disabled = !n || !rights.assemble || !rights.copy;
  turnBtn.disabled = !rights.assemble;
  [addBlank, addFile].forEach((b) => {
    b.disabled = !rights.assemble;
  });
}
function rotatePicked(d) {
  const sel = [...pickedPages];
  if (!sel.length) return;
  flip(() => {
    sel.forEach((p) => {
      const was = p.rot;
      p.rot += d;
      const z = zFor(p);
      place(p);
      if (!reduce) p.inner.animate([{ transform: turned(p, z, was) }, { transform: turned(p, z) }], MOVE);
    });
  }, MOVE);
  commit();
}
/** Pages turned while they are read: each where it stands, and the one being read still at the top of the view. */
function turnPages(which, d) {
  which = which.filter(Boolean);
  if (!which.length || !rights.assemble) return;
  if (editing) finishEdit();
  finishBlock();
  hideSelBar();
  const was = new Map(which.map((p) => [p, p.rot]));
  which.forEach((p) => (p.rot += d));
  movePages(() => {
    if (fitted) zoom = fitZ();
    pages.forEach((p) => place(p));
    stage.scrollTop = pages[nowAt].el.offsetTop - topGap();
    heldTop = stage.scrollTop;
    heldY = 0;
  }, MOVE);
  if (!reduce)
    for (const [p] of pagesNear(nowAt, 60)) {
      if (!was.has(p)) continue;
      const z = zFor(p);
      moving.push(p.inner.animate([{ transform: turned(p, z, was.get(p)) }, { transform: turned(p, z) }], MOVE));
    }
  syncPct();
  commit();
}
function deletePicked() {
  if (!pickedPages.size || !rights.assemble) return;
  if (pickedPages.size >= pages.length) {
    say('文档至少需保留一页。');
    return;
  }
  const gone = pages.filter((p) => pickedPages.has(p));
  gone.forEach((p) => {
    const r = p.el.getBoundingClientRect(),
      g = p.el.cloneNode(true);
    g.className = 'pg-ghost';
    g.style.cssText = `left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px`;
    const src = p.canvas,
      c = g.querySelector('canvas');
    if (src && c) c.getContext('2d').drawImage(src, 0, 0);
    document.body.appendChild(g);
    const a = g.animate(
      [
        { opacity: 1, transform: 'none' },
        { opacity: 0, transform: 'scale(.92)' },
      ],
      MOVE
    );
    a.onfinish = () => g.remove();
  });
  flip(() => {
    pages = pages.filter((p) => !pickedPages.has(p));
    pickedPages = new Set();
    setList();
  }, MOVE);
  nowAt = clamp(nowAt, 0, pages.length - 1);
  syncPageNo();
  syncPicked();
  commit();
}
// dragging: the paper follows the pointer, the rest make room; a press that doesn't move picks the page
const picker = pagePicker();
let pageDrag = null;
list.addEventListener(
  'pointerdown',
  (e) => {
    if (!pagesMode || e.button) return;
    if (e.target.closest('.add-tile')) return;
    const pg = pageAt(e);
    if (!pg) {
      pickedPages = new Set();
      syncPicked();
      return;
    }
    e.preventDefault();
    pageDrag = { pg, sx: e.clientX, sy: e.clientY, moved: false, id: e.pointerId };
  },
  true
);
addEventListener('pointermove', (e) => {
  const d = pageDrag;
  if (!d) return;
  const dx = e.clientX - d.sx,
    dy = e.clientY - d.sy;
  if (!d.moved) {
    if (Math.hypot(dx, dy) < 5 || !rights.assemble) return;
    d.moved = true;
    d.pg.el.classList.add('lifted');
    d.group = pickedPages.has(d.pg) && pickedPages.size > 1 ? pages.filter((p) => pickedPages.has(p)) : [d.pg];
  }
  d.pg.el.style.transform = `translate(${dx}px, ${dy}px)`;
  const rest = pages.filter((p) => !d.group.includes(p));
  let at = rest.length;
  for (let i = 0; i < rest.length; i++) {
    const r = rest[i].el.getBoundingClientRect();
    if ((e.clientY < r.bottom + 20 && e.clientX < r.left + r.width / 2) || e.clientY < r.top) {
      at = i;
      break;
    }
  }
  const next = [...rest.slice(0, at), ...d.group, ...rest.slice(at)];
  if (next.some((p, i) => p !== pages[i])) {
    const before = d.pg.el.getBoundingClientRect();
    flip(
      () => {
        pages = next;
        setList();
      },
      MOVE,
      d.pg
    );
    const after = d.pg.el.getBoundingClientRect();
    d.sx += after.left - before.left;
    d.sy += after.top - before.top;
    d.pg.el.style.transform = `translate(${e.clientX - d.sx}px, ${e.clientY - d.sy}px)`;
    d.changed = true;
  }
});
addEventListener('pointerup', (e) => {
  const d = pageDrag;
  if (!d) return;
  pageDrag = null;
  if (!d.moved) {
    pickedPages = picker.click(pages, pickedPages, d.pg, e.shiftKey);
    syncPicked();
    return;
  }
  d.pg.el.classList.remove('lifted');
  const t = d.pg.el.style.transform;
  d.pg.el.style.transform = '';
  if (!reduce && t) d.pg.el.animate([{ transform: t }, { transform: 'none' }], MOVE);
  if (d.changed) {
    commit();
    pages.forEach((p, i) => {
      p.no.textContent = i + 1;
    });
  }
});
list.addEventListener('dblclick', (e) => {
  if (!pagesMode) return;
  const pg = pageAt(e);
  if (pg) leavePages(pages.indexOf(pg));
});

// adding: a PDF's pages, or a picture as a page of its own
async function pagesFrom(data, sid, name) {
  const got = await loadPdf(data, name);
  if (!got) return null;
  const { doc } = got,
    out = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const v = (await doc.getPage(n)).getViewport({ scale: 1 });
    out.push(makePage({ doc, n, sid }, v.width, v.height, v.transform));
  }
  return { doc, out, password: got.password };
}
function insert(added) {
  flip(() => {
    pages = [...pages, ...added];
    setList();
  }, MOVE);
  added.forEach((p) => drawMarks(p));
  commit();
  syncPageNo();
  if (pagesMode) {
    pickedPages = new Set(added);
    syncPicked();
    const r = addTile.getBoundingClientRect(),
      s = stage.getBoundingClientRect(),
      over = r.bottom - (s.bottom - 124);
    if (over > 0) glideTo(stage.scrollTop + over);
  }
}
// files from outside (a drop on the page view), read the way Import from File reads what's picked
const addPaths = async (paths) => addFiles(await own.addSources(paths));
async function addFiles(added) {
  for (const f of added || []) {
    const got = await sourcePages(f);
    if (!got) continue;
    if (got.bad) {
      say(got.bad === 'refused' ? '暂不支持该文件格式。' : '文件已损坏，或并非有效的 PDF 文档。');
      continue;
    }
    fileSize += f.size;
    syncCount();
    insert(got.out);
  }
}
// one file to add, as the Rust side took it in ({ id, name, kind, size }): { out } its pages, not yet in the list; null
// when it needs a password nobody gave; { bad: 'refused' | 'damaged' } when it can't be added
async function sourcePages(f) {
  if (f.kind === 'refused') return { bad: 'refused' };
  let bytes;
  try {
    bytes = new Uint8Array(await own.readSource(f.id));
  } catch {
    return { bad: 'damaged' };
  }
  if (f.kind === 'pdf') {
    let got;
    try {
      got = await pagesFrom(bytes, f.id, f.name);
    } catch (e) {
      if (e instanceof JobError) throw e;
      return { bad: 'damaged' };
    }
    if (!got) return null;
    if (got.password) await own.sourcePassword(f.id, got.password);
    docs.set(f.id, got.doc);
    return { out: got.out };
  }
  let img;
  try {
    img = await createImageBitmap(new Blob([bytes]));
  } catch {
    return { bad: 'damaged' };
  }
  const k = Math.min(595 / img.width, 842 / img.height, 1);
  return { out: [makePage({ img, sid: f.id }, img.width * k, img.height * k)] };
}

// ---------- side panels: the same ones as DotAny Image's ----------
// the custom colour after the swatches is the family's part (shared/web/colour-picker.js), with the eyedropper; it is
// kept open across panels
const customKeep = colourState(),
  hlCustom = colourState();
const swatches = (cur, pick) =>
  swatchRow({
    colours: SWATCHES,
    cur,
    pick,
    state: customKeep,
    holdKeys: true,
    eyedrop: startPicking,
    eyedropStop: () => stopPicking(),
  });
const SWATCHES = ['#FFFFFF', '#151413', '#75716B', '#B3261E', '#1F4FA8', '#2C6E49'];
const label = (t) => el('span', 'side-label dyn', T(t));
const softBtn = (id, text, cls = 'btn soft') => {
  const b = el('button', cls + ' dyn', T(text));
  b.type = 'button';
  b.id = id;
  b.addEventListener('mousedown', (e) => e.preventDefault());
  return b;
};
// the family's slider (shared/web/parts.js), with this tool's names and units
const slider = ({ id, label: name, min, max, step = 1, value, unit, onInput, onChange }) => {
  let v = value;
  const s = familySlider({
    id,
    label: name,
    min,
    max,
    step,
    get: () => v,
    input: (n) => {
      v = n;
      onInput(n);
    },
    fmt: (n) => n + unit,
  });
  s.querySelector('input').addEventListener('change', () => onChange && onChange(v));
  return { root: s };
};
const allowed = (k) =>
  k === 'edit' || k === 'redact' || k === 'number' ? rights.modify : k === 'capture' ? rights.copy : rights.annotate;
function setTool(k) {
  if (editing) finishEdit();
  finishBlock();
  hoverBlock = null;
  stage.classList.remove('over-mark');
  if (k && !allowed(k)) return;
  stopPicking();
  closeSheets();
  if (capture) clearCapture();
  if (k && pagesMode) leavePages();
  if (k && findBox.classList.contains('on')) closeFind();
  // the brush button always starts drawing: the eraser is a choice made in its panel each time
  if (k === 'brush' && tool !== 'brush') brush.erase = false;
  tool = k;
  stage.style.cursor = '';
  pick(null);
  TOOLS.forEach(([t]) => root.classList.toggle('tool-' + t, t === k));
  if (k === 'edit') pages.forEach(readBlocks);
  toolBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.k === k)));
  if (k) infoBtn.setAttribute('aria-pressed', 'false');
  if (k === 'hl') highlightSelection();
  ring.classList.remove('on');
  shell.closeAll();
  syncSeg();
  renderPanel();
}
function renderPanel() {
  const info = infoBtn.getAttribute('aria-pressed') === 'true',
    was = side.classList.contains('on');
  stopPicking();
  if (!opened || ((!tool || tool === 'edit' || tool === 'capture') && !info)) {
    side.classList.remove('on');
    if (was) syncPads();
    return;
  }
  side.textContent = '';
  const body = el('div', 'side-body'),
    titles = {
      hl: '高亮',
      brush: '画笔',
      box: '矩形',
      text: '笔注',
      sign: '签名',
      redact: '密文涂黑',
      number: '页码',
    };
  side.append(el('h3', 'dyn', T(info ? '信息' : titles[tool])), body);
  if (info) panelInfo(body);
  else if (tool === 'hl') panelHl(body);
  else if (tool === 'brush') panelBrush(body);
  else if (tool === 'text') panelText(body);
  else if (tool === 'sign') panelSign(body);
  else if (tool === 'redact') panelRedact(body);
  else if (tool === 'box') panelBox(body);
  else if (tool === 'number') panelNumber(body);
  side.classList.add('on');
  if (!was) syncPads();
}
function panelHl(body) {
  const kinds = el('div', 'hl-kind'),
    names = [
      ['hl', '高亮', 'highlight'],
      ['under', '下划线', 'underline'],
      ['strike', '删除线', 'strike'],
    ];
  names.forEach(([k, t]) => {
    const b = el('button', 'chip dyn');
    b.type = 'button';
    b.id = 'kind-' + k;
    b.append(el('span', '', T(t)));
    b.setAttribute('aria-pressed', String(k === hlKind));
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', () => {
      if (k === hlKind) return;
      sound();
      hlKind = k;
      renderPanel();
    });
    kinds.appendChild(b);
  });
  body.append(kinds);
  // always one row (so not .chips, whose long words take a row of their own): words too long for three equal parts take
  // what each needs; where even that is too much, icons stand for them
  const tight = () => [...kinds.children].some((b) => b.firstChild.offsetWidth > b.clientWidth - 8);
  if (tight()) kinds.classList.add('as-long');
  if (tight() || kinds.scrollWidth > kinds.clientWidth)
    names.forEach(([, t, n], i) => {
      const b = kinds.children[i];
      b.innerHTML = icon(n);
      // the browser's own tip: one drawn inside the panel would make it scroll
      b.title = T(t);
      b.setAttribute('aria-label', T(t));
    });
  const c = el('div'),
    row = el('div', 'sw-row');
  const btns = Object.entries(HL).map(([k, v]) => {
    const b = el('button', 'swatch');
    b.type = 'button';
    b.id = 'hl-' + k;
    b.style.setProperty('--c', v);
    b.setAttribute('aria-label', k);
    b.setAttribute('aria-pressed', String(k === inks[hlKind]));
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', () => {
      sound();
      inks[hlKind] = k;
      mark();
      if (HL_HEX[k]) custom.setFrom(HL_HEX[k]);
    });
    row.appendChild(b);
    return b;
  });
  const custom = customColour({
    state: hlCustom,
    id: 'hlColor',
    holdKeys: true,
    eyedrop: startPicking,
    eyedropStop: () => stopPicking(),
    pick: (colour) => {
      inks[hlKind] = colour;
      mark();
    },
  });
  const mark = () => {
    btns.forEach((b) => b.setAttribute('aria-pressed', String(b.id === 'hl-' + inks[hlKind])));
    custom.more.setAttribute('aria-pressed', String(!HL[inks[hlKind]]));
  };
  row.appendChild(custom.more);
  custom.setFrom(hlHex(inks[hlKind]));
  mark();
  c.append(label('色彩'), row, custom.box);
  body.append(c);
}
function panelBrush(body) {
  // drawing or erasing: the eraser takes a stroke it passes over away whole, so it has nothing to set
  const modes = el('div', 'chips two brush-mode');
  [
    ['pen', '画笔'],
    ['erase', '橡皮擦'],
  ].forEach(([k, t]) => {
    const b = el('button', 'chip dyn', T(t));
    b.type = 'button';
    b.id = 'brush-' + k;
    b.setAttribute('aria-pressed', String((k === 'erase') === brush.erase));
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', () => {
      if ((k === 'erase') === brush.erase) return;
      sound();
      brush.erase = k === 'erase';
      ring.classList.remove('on');
      morph(side, renderPanel, () => [...side.querySelectorAll('.side-body > :not(.brush-mode)')]);
    });
    modes.appendChild(b);
  });
  body.append(modes);
  if (brush.erase) {
    // every stroke drawn in the document at once, as one step to undo
    const row = el('div', 'side-row'),
      b = el('button', 'btn soft dyn', T('清除全部笔迹'));
    b.type = 'button';
    b.id = 'brushClear';
    b.disabled = !pages.some((p) => p.marks.some((m) => m.t === 'brush'));
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', () => {
      sound();
      clearInk();
    });
    row.appendChild(b);
    body.append(row);
    return;
  }
  const c = el('div');
  c.append(
    label('色彩'),
    swatches(brush.color, (v) => {
      brush.color = v;
    })
  );
  body.append(
    c,
    slider({
      id: 'brushSize',
      label: '笔画粗细',
      min: 1,
      max: 20,
      value: brush.size,
      unit: ' pt',
      onInput: (v) => {
        brush.size = v;
      },
    }).root
  );
}
// the colour new redactions are filled with, and the picked one's: it is what the saved page is burned with
function panelRedact(body) {
  const m = picked && picked.m.t === 'redact' ? picked.m : null,
    cur = m ? keptColour(m.color, INK) : redactColor;
  redactShown = cur;
  const c = el('div');
  c.append(
    label('色彩'),
    swatches(cur, (v, final) => {
      redactColor = redactShown = v;
      if (final) store.set('dotany-pdf-redact', v);
      const t = picked && picked.m.t === 'redact' ? picked : null;
      if (!t) return;
      t.m.color = v;
      drawMarks(t.pg);
      if (final) commit();
    })
  );
  body.append(c);
}
// ---------- rectangles: a frame round something, or a cover over it ----------
const strokeKeep = colourState(),
  fillKeep = colourState();
// what the next one is drawn with; the colour a side had before it was turned off comes back with it
let boxNow = { stroke: '#B3261E', fill: null, size: 1.5 },
  boxWas = { stroke: '#B3261E', fill: '#FFFFFF' },
  // the rectangle the panel is about, null while it is about the next one
  boxShown = null;
try {
  const v = JSON.parse(store.get('dotany-pdf-box') || 'null'),
    c = (x) => (x ? keptColour(x, null) : null);
  if (v && (c(v.stroke) || c(v.fill)) && v.size >= 0.5 && v.size <= 12)
    boxNow = { stroke: c(v.stroke), fill: c(v.fill), size: v.size };
} catch {
  /* the first one's look */
}
function panelBox(body) {
  const at = picked && picked.m.t === 'box' ? picked : null,
    cur = at ? at.m : boxNow;
  boxShown = at ? at.m : null;
  const set = (more, final) => {
    Object.assign(boxNow, more);
    for (const k of ['stroke', 'fill']) if (more[k]) boxWas[k] = more[k];
    if (final) store.set('dotany-pdf-box', JSON.stringify(boxNow));
    if (!at) return;
    Object.assign(at.m, more);
    drawMarks(at.pg);
    if (final) commit();
  };
  const part = (k, name, other, keep, extra) => {
    const box = el('div', 'box-part');
    box.append(
      toggleRow({
        id: 'box-' + k,
        label: name,
        get: () => cur[k],
        toggle() {
          const on = !cur[k];
          // one with neither line nor filling would be nothing: the other comes on as this one goes
          const more = { stroke: cur.stroke, fill: cur.fill, [k]: on ? boxWas[k] : null };
          if (!on && !cur[other]) more[other] = boxWas[other];
          morph(
            side,
            () => {
              set(more, true);
              renderPanel();
            },
            () => []
          );
        },
      })
    );
    if (cur[k])
      box.append(
        swatchRow({
          colours: SWATCHES,
          cur: cur[k],
          state: keep,
          holdKeys: true,
          eyedrop: startPicking,
          eyedropStop: () => stopPicking(),
          pick: (v, final) => set({ [k]: v }, final),
        }),
        ...(extra ? [extra()] : [])
      );
    return box;
  };
  body.append(
    part(
      'stroke',
      '边框',
      'fill',
      strokeKeep,
      () =>
        slider({
          id: 'boxSize',
          label: '边框粗细',
          min: 0.5,
          max: 12,
          step: 0.5,
          value: cur.size,
          unit: ' pt',
          onInput: (v) => set({ size: v }, false),
          onChange: () => set({}, true),
        }).root
    ),
    part('fill', '填充', 'stroke', fillKeep)
  );
  if (cur.fill)
    body.append(el('p', 'side-note dyn', T('填充仅遮盖显示，底层文字仍保留在文件中；彻底移除请使用「密文涂黑」。')));
  if (at) {
    const del = softBtn('boxDelete', '删除矩形');
    del.style.justifyContent = 'center';
    del.addEventListener('click', () => {
      sound();
      removePicked();
    });
    body.append(del);
  }
}

// ---------- page numbers ----------
// how the open file's pages are numbered (numbers.js), null for not at all; replaced whole, never changed in place.
// `numbersWas`: as the file had it when it was opened
let numbers = null,
  numbersWas = null,
  // what the panel's choices are until a place is picked: the last ones used
  numberDraft = { tmpl: '{n}', place: 'bc', start: 1, skip: false, size: 10 };
try {
  numberDraft = {
    ...(keptNumbers(JSON.parse(store.get('dotany-pdf-numbers') || 'null')) || numberDraft),
    start: 1,
    skip: false,
  };
} catch {
  /* the first look */
}
/** What a page's number says and where it stands, or null. */
function numberOn(pg) {
  if (!numbers) return null;
  const words = numberWords(numbers, indexOfPage(pg), pages.length);
  textMeter.font = `400 ${numbers.size}px ${fontText()}`;
  return { words, size: numbers.size, ...numberAt(numbers, pg, pg.rot, textMeter.measureText(words).width) };
}
function drawNumber(pg) {
  if (pg.numEl) pg.numEl.remove();
  pg.numEl = null;
  const n = numberOn(pg);
  if (!n || !n.words) return;
  pg.numEl = svgEl(
    'text',
    {
      x: n.x,
      y: n.y,
      transform: `rotate(${n.angle} ${n.x} ${n.y})`,
      fill: INK,
      'font-size': n.size,
      class: 'm-text m-number',
      'data-ink': INK,
    },
    pg.svg
  );
  pg.numEl.textContent = n.words;
}
let numbersDrawn = false;
function syncNumbers() {
  if (!numbers && !numbersDrawn) return;
  numbersDrawn = !!numbers;
  pages.forEach(drawNumber);
}
function setNumbers(next, final = true) {
  numbers = next;
  if (next) numberDraft = next;
  syncNumbers();
  if (!final) return;
  if (next) store.set('dotany-pdf-numbers', JSON.stringify(next));
  commit();
}
function panelNumber(body) {
  const cur = () => numbers || numberDraft,
    // the page being read, or the first that has a number
    sample = (how) => numberWords(how, Math.max(how.skip ? 1 : 0, nowAt), Math.max(pages.length, 2));
  // a small page, to put the number on where it is to stand
  const paper = el('div', 'num-page'),
    pl = el('i', 'num-pl'),
    lines = el('div', 'num-lines');
  for (let i = 0; i < 6; i++) lines.appendChild(el('i'));
  paper.append(pl, lines);
  const spots = PLACES.map((place) => {
    const b = el('button', 'num-spot dyn');
    b.type = 'button';
    b.id = 'num-' + place;
    b.dataset.at = place;
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', () => {
      sound();
      const first = !numbers;
      if (!first && numbers.place === place) return;
      if (first) {
        morph(
          side,
          () => {
            setNumbers({ ...numberDraft, place });
            renderPanel();
          },
          () => []
        );
        say('已为全部页面添加页码。');
      } else {
        setNumbers({ ...numbers, place });
        sync();
      }
    });
    paper.appendChild(b);
    return b;
  });
  const change = (more, final) => {
    if (numbers) setNumbers({ ...numbers, ...more }, final);
    else numberDraft = { ...numberDraft, ...more };
    sync();
  };
  const looks = ['{n}', '- {n} -', '{n} / {N}', T('第 {n} 页')];
  // one made in another language keeps its own words
  if (!looks.includes(cur().tmpl)) looks[3] = cur().tmpl;
  const kinds = el('div', 'chips two'),
    kindBtns = looks.map((tmpl) => {
      const b = el('button', 'chip dyn');
      b.type = 'button';
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => {
        if (cur().tmpl === tmpl) return;
        sound();
        change({ tmpl });
      });
      kinds.appendChild(b);
      return b;
    });
  const look = el('div');
  look.append(label('格式'), kinds);
  const from = el('div', 'row compact num-from'),
    step = (id, n, tip, d) => {
      const b = el('button', 'tb');
      b.type = 'button';
      b.id = id;
      b.innerHTML = icon(n);
      b.setAttribute('aria-label', T(tip));
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => {
        sound();
        change({ start: clamp(cur().start + d, 0, 9999) });
      });
      return b;
    },
    less = step('numLess', 'minus', '减小', -1),
    more = step('numMore', 'plus', '增大', 1),
    field = el('span', 'fi num-in'),
    fieldIn = document.createElement('input');
  fieldIn.type = 'text';
  fieldIn.id = 'numStart';
  fieldIn.inputMode = 'numeric';
  fieldIn.setAttribute('aria-label', T('起始页码'));
  field.append(fieldIn);
  inkfall(fieldIn);
  fieldIn.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter' || e.key === 'Escape') fieldIn.blur();
  });
  fieldIn.addEventListener('change', () => {
    const v = parseInt(fieldIn.value, 10);
    if (v >= 0 && v <= 9999 && v !== cur().start) change({ start: v });
    else sync();
  });
  const stepper = el('span', 'num-step');
  stepper.append(less, field, more);
  from.append(el('b', 'dyn', T('起始页码')), stepper);
  const skip = toggleRow({
    id: 'numSkip',
    label: '首页不编号',
    get: () => cur().skip,
    toggle: () => change({ skip: !cur().skip }),
  });
  function sync() {
    const how = cur();
    spots.forEach((b) => {
      b.textContent = sample(how);
      b.setAttribute('aria-pressed', String(!!numbers && b.dataset.at === how.place));
    });
    const on = numbers ? spots[PLACES.indexOf(how.place)] : null;
    pl.style.opacity = on ? 1 : 0;
    if (on) {
      // as far from the words on the left as on the right, wherever they stand in their place
      const words = document.createRange();
      words.selectNodeContents(on);
      const r = words.getBoundingClientRect(),
        box = paper.getBoundingClientRect();
      pl.style.width = r.width + 16 + 'px';
      pl.style.transform = `translate(${r.left - box.left - 8}px, ${on.offsetTop + (on.offsetHeight - 24) / 2}px)`;
    }
    kindBtns.forEach((b, i) => {
      b.textContent = sample({ ...how, tmpl: looks[i] });
      b.setAttribute('aria-pressed', String(looks[i] === how.tmpl));
    });
    fieldIn.value = how.start;
    less.disabled = how.start <= 0;
  }
  const where = el('div');
  where.append(label('位置'), paper);
  if (!numbers) where.append(el('p', 'side-note num-hint dyn', T('点选位置，即可为全部页面添加页码。')));
  body.append(
    where,
    look,
    slider({
      id: 'numSize',
      label: '字号',
      min: NUMBER_SIZES[0],
      max: NUMBER_SIZES[1],
      value: cur().size,
      unit: ' pt',
      onInput: (v) => change({ size: v }, false),
      onChange: () => numbers && setNumbers(numbers),
    }).root,
    from,
    skip
  );
  if (numbers) {
    const off = softBtn('numRemove', '移除页码');
    off.style.justifyContent = 'center';
    off.addEventListener('click', () => {
      sound();
      morph(
        side,
        () => {
          setNumbers(null);
          renderPanel();
        },
        () => []
      );
    });
    body.append(off);
  }
  // the places are measured once the panel is laid out, and the capsule is in its place from the start
  pl.style.transition = 'none';
  sync();
  void pl.offsetWidth;
  pl.style.transition = '';
}
function panelText(body) {
  const m = picked && picked.m.t === 'text' ? picked.m : editing,
    cur = m || words;
  const apply = (k, v, final) => {
    words[k] = v;
    const t = editing || (picked && picked.m);
    if (!t) return;
    t[k] = v;
    if (editing) syncEditStyle();
    else {
      drawMarks(picked.pg);
      if (final) commit();
    }
  };
  const face = el('div'),
    faceBtn = el('button', 'btn soft note-font'),
    faceNow = el('span', 'font-n');
  faceBtn.type = 'button';
  faceBtn.id = 'textFont';
  faceNow.textContent = T('默认字体');
  faceBtn.append(faceNow);
  faceBtn.insertAdjacentHTML('beforeend', icon('chevron'));
  faceBtn.addEventListener('mousedown', (e) => e.preventDefault());
  const showFace = (list) => {
    const f = cur.font && knownFont(list, cur.font);
    faceNow.textContent = cur.font ? (f ? fontName(f) : cur.font) : T('默认字体');
    faceNow.style.fontFamily = cur.font ? cssName(cur.font) + ', var(--font-text)' : '';
  };
  systemFonts().then(showFace);
  faceBtn.addEventListener('click', async () => {
    sound();
    // the note being written or picked now: the menu's search takes the focus, which ends the writing
    const t = editing || (picked && picked.m.t === 'text' ? picked.m : null),
      pg = editing ? editingPg : picked && picked.pg,
      list = await systemFonts();
    fontMenu(faceBtn, list, {
      text: (editing ? editIn.value : cur.words) || '',
      first: '默认字体',
      firstOn: !cur.font,
      isOn: (f) => cur.font === f.name,
      pick: (f) => {
        const v = f ? f.name : null;
        words.font = v;
        cur.font = v;
        if (t) {
          t.font = v;
          if (editing === t) syncEditStyle();
          else if (pg && pg.marks.includes(t)) {
            drawMarks(pg);
            commit();
          }
        }
        showFace(list);
      },
      back: () => (editing ? editIn.focus() : faceBtn.focus()),
    });
  });
  face.append(label('字体'), faceBtn);
  const c = el('div');
  c.append(
    label('色彩'),
    swatches(cur.color, (v, final) => apply('color', v, final))
  );
  const size = slider({
    id: 'textSize',
    label: '字号',
    min: 8,
    max: 48,
    value: cur.size,
    unit: ' pt',
    onInput: (v) => apply('size', v, false),
    onChange: () => {
      if (picked && !editing) commit();
    },
  });
  const bold = el('button', 'row compact');
  bold.type = 'button';
  bold.id = 'textBold';
  bold.setAttribute('role', 'switch');
  bold.setAttribute('aria-checked', String(!!cur.bold));
  bold.innerHTML = '<span class="row-t"><b></b></span><i class="tog"></i>';
  bold.querySelector('b').textContent = T('加粗');
  bold.addEventListener('mousedown', (e) => e.preventDefault());
  bold.addEventListener('click', () => {
    sound();
    const v = bold.getAttribute('aria-checked') !== 'true';
    bold.setAttribute('aria-checked', String(v));
    apply('bold', v, true);
  });
  body.append(face, c, size.root, bold);
  if (picked && picked.m.t === 'text') {
    const del = softBtn('textDelete', '删除笔注'),
      { pg } = picked;
    del.style.justifyContent = 'center';
    del.addEventListener('mousedown', (e) => e.preventDefault());
    del.addEventListener('click', () => {
      sound();
      // the note this panel is about, whether it is still picked, being written (a click on it opens it), or neither
      if (editing === m) {
        editIn.value = '';
        finishEdit();
        renderPanel();
        return;
      }
      if (pg.marks.includes(m)) picked = { pg, m };
      removePicked();
    });
    body.appendChild(del);
  }
}
// signing: write once, and it's there next time. The picture stays on this computer
function saveSig(sig) {
  signature = sig;
  store.set('dotany-pdf-sign', sig ? JSON.stringify(sig) : null);
}
async function importSignature() {
  let bytes;
  try {
    bytes = new Uint8Array(await own.pickPicture(T('图像')));
  } catch {
    return;
  }
  const blob = new Blob([bytes], { type: bytes[0] === 0xff ? 'image/jpeg' : 'image/png' });
  const url = await new Promise((ok) => {
    const r = new FileReader();
    r.onload = () => ok(r.result);
    r.readAsDataURL(blob);
  });
  const i = new Image();
  i.onload = () => {
    saveSig({ w: i.width, h: i.height, img: url });
    if (tool === 'sign') renderPanel();
  };
  i.src = url;
}
function panelSign(body) {
  const pad = el('div', 'sign-pad'),
    c = el('canvas'),
    hint = el('span', 'sign-hint dyn', T('在此绘制手写签名'));
  c.id = 'signPad';
  pad.append(c, hint);
  const W = 232,
    H = 110,
    dpr = devicePixelRatio || 1;
  c.width = W * dpr;
  c.height = H * dpr;
  const g = c.getContext('2d');
  g.scale(dpr, dpr);
  g.lineCap = g.lineJoin = 'round';
  g.lineWidth = 2.4;
  g.strokeStyle = getComputedStyle(root).getPropertyValue('--text');
  let strokes = signature && signature.strokes ? signature.strokes.map((a) => a.slice()) : [],
    now = null;
  const paint = () => {
    g.clearRect(0, 0, W, H);
    hint.hidden = !!strokes.length || !!(signature && signature.img);
    strokes.forEach((a) => g.stroke(new Path2D(smooth(a))));
  };
  if (signature && signature.img) {
    const i = new Image();
    i.onload = () => {
      const k = Math.min(W / i.width, H / i.height);
      g.drawImage(i, (W - i.width * k) / 2, (H - i.height * k) / 2, i.width * k, i.height * k);
    };
    i.src = signature.img;
  }
  const at = (e) => {
    const r = c.getBoundingClientRect();
    return [((e.clientX - r.left) * W) / r.width, ((e.clientY - r.top) * H) / r.height];
  };
  c.addEventListener('pointerdown', (e) => {
    if (e.button) return;
    e.preventDefault();
    if (signature && signature.img) saveSig(null);
    c.setPointerCapture(e.pointerId);
    now = at(e);
    strokes.push(now);
    paint();
  });
  c.addEventListener('pointermove', (e) => {
    if (!now) return;
    now.push(...at(e));
    paint();
  });
  const stop = () => {
    if (!now) return;
    now = null;
    saveSig({ w: W, h: H, strokes: strokes.map((a) => a.map((n) => Math.round(n * 10) / 10)) });
  };
  c.addEventListener('pointerup', stop);
  c.addEventListener('pointercancel', stop);
  paint();
  const row = el('div', 'side-row'),
    clear = softBtn('signClear', '重写'),
    imp = softBtn('signImport', '导入签名图片');
  clear.addEventListener('click', () => {
    sound();
    strokes = [];
    saveSig(null);
    renderPanel();
  });
  imp.addEventListener('click', () => {
    sound();
    importSignature();
  });
  row.append(clear, imp);
  body.append(pad, row);
  if (picked && picked.m.t === 'sign') {
    const del = softBtn('signDelete', '删除签名');
    del.style.justifyContent = 'center';
    del.addEventListener('click', () => {
      sound();
      removePicked();
    });
    body.appendChild(del);
  }
}
function panelInfo(body) {
  const dl = el('dl', 'info-list'),
    p = pages[nowAt];
  const row = (k, v) => {
    if (!v) return;
    const d = el('div');
    d.append(el('dt', 'dyn', T(k)), el('dd', 'dyn', v));
    d.lastChild.dataset.file = '';
    dl.appendChild(d);
  };
  row('文档标题', meta_.title);
  row('作者', meta_.author);
  row('格式', 'PDF' + (meta_.version ? ' ' + meta_.version : ''));
  row('总页数', String(pages.length));
  if (p) {
    const mm = (n) => Math.round((n / 72) * 25.4),
      a4 = Math.abs(p.w - 595) < 3 && Math.abs(p.h - 842) < 3;
    row('页面尺寸', (a4 ? 'A4 · ' : '') + `${mm(p.w)} × ${mm(p.h)} mm`);
  }
  row('文件大小', money(fileSize));
  row('创建工具', meta_.producer);
  row('创建时间', meta_.created);
  body.appendChild(dl);
  infoFonts(body);
}
// The fonts the document is written in: whether the file carries each one, and whether this computer has it. A font it
// has is what an edited paragraph is written in (restyle.rs): installing a missing one is all it takes
async function infoFonts(body) {
  const sids = [...new Set(pages.map((p) => p.src.sid).filter((s) => s >= 0))];
  let found = [];
  try {
    for (const s of sids)
      for (const f of await own.docFonts(s)) if (!found.some((g) => g.name === f.name)) found.push(f);
  } catch {
    return;
  }
  if (!found.length || !body.isConnected) return;
  const sec = el('div', 'info-fonts'),
    list = el('div', 'lic-list');
  // what this computer hasn't got first: those are the ones to install
  found = found.sort((a, b) => !!a.installed - !!b.installed);
  for (const f of found) {
    const r = el('div', 'lic-row'),
      n = el('span', 'lic-n'),
      name = el('b', '', f.installed ? fontName(f.installed) : f.name);
    if (f.installed) name.style.fontFamily = cssName(f.installed.name) + ', var(--font-text)';
    name.dataset.file = '';
    n.append(name, el('small', 'dyn', T(f.embedded ? '已嵌入' : '未嵌入')));
    const here = el('span', 'lic-l dyn', T(f.installed ? '本机已安装' : '本机未安装'));
    if (!f.installed) here.classList.add('miss');
    r.append(n, here);
    list.appendChild(r);
  }
  sec.append(label('字体'), list);
  if (found.some((f) => !f.installed))
    sec.appendChild(el('p', 'side-note dyn', T('安装缺失字体后，编辑文字时将自动调用。')));
  body.appendChild(sec);
}
function closePanels() {
  // a bookmark being renamed keeps its name when its panel closes
  if (bmRename) bmRename.input.blur();
  const was = tocPanel.classList.contains('on') || infoBtn.getAttribute('aria-pressed') === 'true';
  tocPanel.classList.remove('on');
  root.classList.remove('toc-on');
  tocBtn.setAttribute('aria-pressed', 'false');
  infoBtn.setAttribute('aria-pressed', 'false');
  renderPanel();
  syncPads();
  return was;
}
function closeAll() {
  let was = closePanels();
  if (closeFind()) was = true;
  if (shell.closeAll()) was = true;
  return was;
}
tocBtn.addEventListener('click', () => {
  sound();
  if (pagesMode) leavePages();
  const on = !tocPanel.classList.contains('on');
  shell.closeAll();
  if (on && tool && !roomForBoth()) setTool('');
  tocPanel.classList.toggle('on', on);
  root.classList.toggle('toc-on', on);
  tocBtn.setAttribute('aria-pressed', String(on));
  syncPads();
  if (on) placeTocPill();
});
infoBtn.addEventListener('click', () => {
  sound();
  if (pagesMode) leavePages();
  const on = infoBtn.getAttribute('aria-pressed') !== 'true';
  closeFind();
  shell.closeAll();
  if (tool) setTool('');
  infoBtn.setAttribute('aria-pressed', String(on));
  renderPanel();
});
pagesBtn.addEventListener('click', () => {
  sound();
  if (pagesMode) leavePages();
  else enterPages();
});
// the family's card, menu and settings open over the page: this page's own panels make room for them
// only the moment one opens: closing panels changes classes too, which this would otherwise hear again
let familyOpen = false;
new MutationObserver(() => {
  const now = !!document.querySelector('.dlg.on, .set.on, .pop.on:not(#toolMenu)');
  if (now && !familyOpen) {
    familyOpen = true;
    if (tocPanel.classList.contains('on') || infoBtn.getAttribute('aria-pressed') === 'true') closePanels();
    closeFind();
    shell.closePop();
  }
  familyOpen = now;
}).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['class'] });

// ---------- the contents, on the left, laid out as DotAny Books's ----------
// The file's bookmarks (its outline) as one flat list with depths (bookmarks.js). Picking, dragging and renaming a row are
// Archive's rows'; Tab and Shift+Tab move the picked rows a level in or out while the list has the focus. Bookmarks are
// part of the file, so they change only where the file allows assembling it (ISO 32000-1, table 22, bit 11), and every
// change goes on the undo list. A save sends them only when they differ from the file's own (planOf).
// An entry with entries under it folds them away and back with the fold mark of Text's code folding (a chevron that
// turns down when open), or with Left and Right while the list has the focus. The file says which start folded (a
// negative /Count); after that, folding is only how the list is looked at (`bmShut`, the ids folded): no change to the
// file, and a save writes it, as each entry's /Count sign, only along with bookmarks that were edited. The entry for the
// page being read opens what it is under whenever the page changes or a search jumps, unless that was folded by hand:
// the folded entry then stands for it.
let tocRows = [],
  tocPill = null,
  tocList = null,
  bmPicked = new Set(),
  bmAnchor = null,
  bmRename = null,
  bmDrag = null,
  bmSerial = 0,
  bmShut = new Set(),
  // the entries folded by hand: reading on or jumping about leaves them folded
  bmHeld = new Set(),
  bmSeenAt = -1,
  outlineWas = '';
const canBook = () => opened && rights.assemble;
// where a bookmark leads, in the pages as they are now: [page index, how far down]; null for a page that's gone
const whereOf = (e) => {
  const i = indexOfPage(e.key);
  return i < 0 ? null : [i, e.y || 0];
};
function tocHead() {
  const head = el('div', 'toc-head'),
    add = el('button', 'f-b');
  add.type = 'button';
  add.id = 'tocAdd';
  add.innerHTML = icon('plus');
  add.setAttribute('aria-label', T('添加书签'));
  add.dataset.tip = T('添加书签');
  add.disabled = !canBook();
  // the words chosen on the page stay chosen: they are the new bookmark's title
  add.addEventListener('mousedown', (e) => e.preventDefault());
  add.addEventListener('click', () => {
    sound();
    addBookmark();
  });
  head.append(el('h3', 'dyn', T('目录')), add);
  return head;
}
function drawToc() {
  if (bmRename) bmRename.done = true;
  bmRename = null;
  const y = tocList ? tocList.scrollTop : 0,
    focused = !!tocList && tocList.contains(document.activeElement);
  tocPanel.textContent = '';
  const list_ = el('div', 'toc-list');
  tocList = list_;
  list_.id = 'tocList';
  // the same block, so that after a change it glides from the row it was on to the one it is on now
  tocPill = tocPill || el('i', 'toc-pl');
  list_.appendChild(tocPill);
  const marks = outline.length > 0;
  if (marks) {
    list_.tabIndex = 0;
    list_.setAttribute('role', 'tree');
    list_.setAttribute('aria-multiselectable', 'true');
  }
  bmPicked = new Set([...bmPicked].filter((id) => outline.some((e) => e.id === id)));
  bmShut = shutIn(outline, bmShut);
  // a list with levels keeps room for the fold mark on every row, so the titles of one level line up
  const nested = outline.some((e) => e.depth > 0),
    shown = shownOf(outline, bmShut);
  const rows = marks
    ? outline.filter((_, i) => shown[i])
    : pages.map((_, i) => ({ title: T('第 {n} 页', { n: i + 1 }), key: pages[i], depth: 0 }));
  const at = new Map(outline.map((e, i) => [e, i]));
  tocRows = rows.map((t) => {
    const b = el('button', 'toc-row');
    b.type = 'button';
    b.style.paddingLeft = 12 + (t.depth || 0) * 14 + 'px';
    if (marks && nested) {
      const kids = hasKids(outline, at.get(t)),
        fold = el('span', 'toc-fold' + (kids ? '' : ' none') + (kids && !bmShut.has(t.id) ? ' open' : ''));
      fold.setAttribute('aria-hidden', 'true');
      if (kids) {
        fold.innerHTML = icon('next');
        b.setAttribute('aria-expanded', String(!bmShut.has(t.id)));
      }
      b.append(fold, el('span', 'toc-t', t.title));
    } else b.textContent = t.title;
    if (marks) {
      // the list takes the focus and the keys, not each row
      b.tabIndex = -1;
      b.dataset.file = '';
      b.dataset.id = t.id;
      b.setAttribute('role', 'treeitem');
      b.setAttribute('aria-level', t.depth + 1);
      if (t.key && indexOfPage(t.key) < 0) b.classList.add('gone');
    }
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', (e) => {
      sound();
      if (!marks) return goTo(t);
      // the fold mark folds and unfolds, and goes nowhere
      if (e.target.closest && e.target.closest('.toc-fold:not(.none)')) {
        list_.focus({ preventScroll: true });
        return setFold(b.__t.id, !bmShut.has(b.__t.id));
      }
      pickRow(t, e);
      list_.focus({ preventScroll: true });
      if (!e.shiftKey && !modKey(e)) goTo(t);
    });
    b.__t = t;
    list_.appendChild(b);
    return b;
  });
  tocPanel.append(tocHead(), list_);
  list_.scrollTop = y;
  if (focused && marks) list_.focus({ preventScroll: true });
  paintPicks();
}
const rowOf = (id) => tocRows.find((b) => b.__t.id === id);
function goTo(t) {
  const i = indexOfPage(t.key);
  // a little of what is above the place shows too
  if (i >= 0) goPage(i, Math.max(0, (t.y || 0) - 8));
  else if (t.url) askLink(t.url, own.openWebLink);
}
// one picked row shows as the dark block that moves between rows; several, as Archive's picked rows
function paintPicks() {
  const many = bmPicked.size > 1;
  tocRows.forEach((b) => {
    const on = many && bmPicked.has(b.__t.id);
    b.classList.toggle('on', on);
    if (b.__t.id != null) b.setAttribute('aria-selected', String(bmPicked.has(b.__t.id)));
  });
  markToc();
}
function pickRow(t, e) {
  const ids = shownEntries().map((x) => x.id);
  if (e && e.shiftKey && bmAnchor != null && ids.includes(bmAnchor)) {
    const a = ids.indexOf(bmAnchor),
      b = ids.indexOf(t.id);
    bmPicked = new Set(ids.slice(Math.min(a, b), Math.max(a, b) + 1));
  } else if (e && modKey(e)) {
    if (bmPicked.has(t.id)) bmPicked.delete(t.id);
    else bmPicked.add(t.id);
    bmAnchor = t.id;
  } else {
    bmPicked = new Set([t.id]);
    bmAnchor = t.id;
  }
  paintPicks();
}
// reading on in the page (the list no longer has the focus) lets go of the rows picked: the block follows the page
function letGoRows() {
  if (!bmPicked.size || bmDrag || bmRename || tocPanel.contains(document.activeElement)) return;
  bmPicked = new Set();
  tocRows.forEach((b) => {
    b.classList.remove('on');
    if (b.__t.id != null) b.setAttribute('aria-selected', 'false');
  });
}
// the entry for the page being read: the last one, in list order, that leads to it or to a page before it; -1 for none
function curEntry() {
  let at = -1;
  outline.forEach((e, i) => {
    const k = indexOfPage(e.key);
    if (k >= 0 && k <= nowAt) at = i;
  });
  return at;
}
function markToc() {
  if (!tocRows.length) return;
  // a new page: its entry shows, what it is under opened (drawn again, which marks it)
  if (outline.length && nowAt !== bmSeenAt && !bmDrag && !bmRename) {
    bmSeenAt = nowAt;
    const cur = curEntry();
    if (cur >= 0 && revealRows(new Set([outline[cur].id]))) return;
  }
  let on = null;
  if (bmPicked.size === 1) on = tocRows.find((b) => bmPicked.has(b.__t.id)) || null;
  else if (!bmPicked.size && outline.length) {
    // an entry folded away is stood for by the entry it is folded under
    const i = shownFor(outline, bmShut, curEntry());
    on = i >= 0 ? rowOf(outline[i].id) || null : null;
  } else if (!bmPicked.size)
    for (const b of tocRows) {
      const i = indexOfPage(b.__t.key);
      if (i >= 0 && i <= nowAt) on = b;
    }
  tocRows.forEach((b) => {
    const v = String(b === on);
    if (b.getAttribute('aria-current') !== v) b.setAttribute('aria-current', v);
  });
  placeTocPill();
}
function placeTocPill() {
  const on = tocRows.find((b) => b.getAttribute('aria-current') === 'true');
  if (!tocPill) return;
  const shows = !!on && on.isConnected && !bmRename;
  tocPill.style.opacity = shows ? 1 : 0;
  if (!shows) return;
  tocPill.style.transform = `translateY(${on.offsetTop}px)`;
  tocPill.style.height = on.offsetHeight + 'px';
}
// a page deleted in the pages view takes its bookmarks' place away: their rows go grey, and a save leaves them out
function syncBookRows() {
  if (outline.length) tocRows.forEach((b) => b.classList.toggle('gone', !!b.__t.key && indexOfPage(b.__t.key) < 0));
}
// the rows as they were, so a change can glide each from there (FLIP): where each sat and how far in
function rowsNow() {
  return new Map(
    tocRows.filter((b) => b.isConnected).map((b) => [b.__t.id, [b.getBoundingClientRect().top, b.style.paddingLeft]])
  );
}
function glideRows(was, skip) {
  if (reduce) return;
  // only the rows in view, before or after: a file can have thousands of bookmarks
  const box = tocList.getBoundingClientRect(),
    inView = (y) => y > box.top - 80 && y < box.bottom + 20;
  for (const b of tocRows) {
    const w = was.get(b.__t.id);
    if (!w || b.__t.id === skip) continue;
    const top = b.getBoundingClientRect().top;
    if (!inView(top) && !inView(w[0])) continue;
    const dy = w[0] - top;
    if (Math.abs(dy) > 0.5) b.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], MOVE);
    if (w[1] !== b.style.paddingLeft) b.animate([{ paddingLeft: w[1] }, { paddingLeft: b.style.paddingLeft }], MOVE);
  }
}
/** The bookmarks changed: drawn again (each row gliding to its new place), and a step on the undo list. */
function setOutline(next, skip) {
  if (outlineKey(next) === outlineKey(outline)) return false;
  const was = rowsNow(),
    before = new Set(tocRows.map((b) => b.__t.id));
  outline = next;
  // what is picked shows: an entry indented under a folded one opens it
  bmShut = revealed(outline, shutIn(outline, bmShut), bmPicked);
  drawToc();
  glideRows(was, skip);
  fadeInRows(before, skip);
  commit();
  return true;
}
// rows that weren't there a moment ago (unfolded, or out from under a deleted entry) fade in where they are
function fadeInRows(before, skip) {
  if (reduce) return;
  const box = tocList.getBoundingClientRect();
  for (const b of tocRows) {
    if (b.__t.id === skip || before.has(b.__t.id)) continue;
    const r = b.getBoundingClientRect();
    if (r.top > box.bottom) break;
    if (r.bottom > box.top) b.animate([{ opacity: 0 }, { opacity: 1 }], MOVE);
  }
}
/** Entry `id`'s children folded away (`shut`) or shown again: the rows below glide to their new places, the chevron
 *  turns, and a picked row that folds away hands the pick to the entry it folds under. */
function setFold(id, shut) {
  const i = outline.findIndex((e) => e.id === id);
  if (i < 0 || !hasKids(outline, i) || bmShut.has(id) === shut) return;
  const was = rowsNow(),
    before = new Set(tocRows.map((b) => b.__t.id));
  bmShut = new Set(bmShut);
  if (shut) {
    bmShut.add(id);
    bmHeld.add(id);
    const under = new Set(outline.slice(i + 1, subtreeEnd(outline, i)).map((e) => e.id));
    if ([...bmPicked].some((x) => under.has(x))) {
      bmPicked = new Set([...bmPicked].filter((x) => !under.has(x)));
      bmPicked.add(id);
      bmAnchor = id;
    }
  } else {
    bmShut.delete(id);
    bmHeld.delete(id);
  }
  drawToc();
  glideRows(was);
  fadeInRows(before);
  const mark = rowOf(id) && rowOf(id).querySelector('.toc-fold');
  if (mark && !reduce)
    mark.animate(
      [{ transform: shut ? 'rotate(90deg)' : 'none' }, { transform: shut ? 'none' : 'rotate(90deg)' }],
      MOVE
    );
}
/** The entries `ids` shown, what they are under opened; false when nothing opened. One under an entry folded by hand
 *  stays hidden. */
function revealRows(ids) {
  const next = revealed(outline, bmShut, ids, bmHeld);
  if (next === bmShut) return false;
  const was = rowsNow(),
    before = new Set(tocRows.map((b) => b.__t.id));
  bmShut = next;
  drawToc();
  glideRows(was);
  fadeInRows(before);
  return true;
}
// the entries shown, in list order: what Shift-picking, the arrows and Select All go through
const shownEntries = () => {
  const s = shownOf(outline, bmShut);
  return outline.filter((_, i) => s[i]);
};
// the picked rows a level in (Tab) or out (Shift+Tab)
const shifted = (out) => (out ? outdent : indent)(outline, bmPicked);
function shiftPicked(out) {
  if (!canBook() || !bmPicked.size) return;
  setOutline(shifted(out));
}
function deleteBookmarks() {
  if (!canBook() || !bmPicked.size) return;
  const ids = outline.map((e) => e.id),
    first = Math.min(...[...bmPicked].map((id) => ids.indexOf(id))),
    next = removeAll(outline, bmPicked);
  // the row that takes the first one's place is picked, so Delete can go on: the first shown one from there, else the
  // last shown before it
  const shown = shownOf(next, shutIn(next, bmShut));
  let at = Math.min(first, next.length - 1);
  while (at < next.length - 1 && !shown[at]) at++;
  while (at > 0 && !shown[at]) at--;
  const then = next[at];
  bmPicked = then ? new Set([then.id]) : new Set();
  bmAnchor = then ? then.id : null;
  if (!next.length) bmPicked = new Set();
  setOutline(next);
  if (tocList && outline.length) tocList.focus({ preventScroll: true });
}
// a new bookmark: at the words chosen on a page, named after them; without any, at the top of the page in view, named
// after the page and opened for its name to be typed
function addBookmark() {
  if (!canBook() || !pages.length) return;
  const got = selected();
  let pg = null,
    y = 0,
    title = '';
  if (got) {
    pg = pages.find((p) => got.r.intersectsNode(p.tl)) || null;
    const rects = pg ? textRects(got.r, pg) : [];
    title = titleOf(got.text);
    if (rects.length && title) y = Math.min(...rects.map((r) => r[1]));
    else pg = null;
  }
  const typed = !pg;
  if (!pg) {
    pg = pages[nowAt];
    if (!pg) return;
    const r = pg.el.getBoundingClientRect(),
      top = stage.getBoundingClientRect().top + topGap();
    y = r.top < top && !(pg.rot % 360) ? toPage(pg, r.left + r.width / 2, top).y : 0;
    title = T('第 {n} 页', { n: nowAt + 1 });
  }
  // the top of the words, with a little room above them
  y = clamp(y - 4, 0, pg.h);
  const entry = { id: ++bmSerial, title, depth: 0, key: pg, y, dest: destAt(pg.vt, y), url: '', open: false };
  const at = placeOf(outline, [pages.indexOf(pg), y], whereOf);
  if (got) got.s.removeAllRanges();
  hideSelBar();
  bmPicked = new Set([entry.id]);
  bmAnchor = entry.id;
  setOutline(insertBookmark(outline, entry, at));
  const b = rowOf(entry.id);
  if (b) {
    b.scrollIntoView({ block: 'nearest' });
    if (!reduce) b.animate([{ opacity: 0 }, { opacity: 1 }], MOVE);
  }
  if (typed) startRename(entry.id);
  else tocList.focus({ preventScroll: true });
}
// renaming: the row becomes a field, as an Academic outline's row does; Enter or leaving it keeps the name, Esc doesn't
function startRename(id) {
  if (!canBook()) return;
  const b = rowOf(id);
  if (!b || !b.isConnected) return;
  const t = b.__t,
    box = el('div', 'toc-row edit'),
    wrap = el('span', 'fi toc-name'),
    input = document.createElement('input');
  box.style.paddingLeft = b.style.paddingLeft;
  const fold = b.querySelector('.toc-fold');
  if (fold) box.appendChild(fold.cloneNode(true));
  input.type = 'text';
  input.id = 'tocRename';
  input.value = t.title;
  input.spellcheck = false;
  input.autocomplete = 'off';
  input.setAttribute('aria-label', T('重命名'));
  wrap.appendChild(input);
  box.appendChild(wrap);
  box.__t = t;
  b.replaceWith(box);
  tocRows[tocRows.indexOf(b)] = box;
  inkfall(input);
  const r = (bmRename = { id, input, done: false });
  placeTocPill();
  const finish = (keep) => {
    if (r.done) return;
    r.done = true;
    bmRename = null;
    if (!(keep && setOutline(renamed(outline, id, input.value)))) drawToc();
    if (tocList) tocList.focus({ preventScroll: true });
  };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      finish(true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      finish(false);
    }
  });
  input.addEventListener('blur', () => setTimeout(() => finish(true), 0));
  input.focus();
  input.select();
}
// the keys while the list has the focus: Tab and Shift+Tab, Delete, F2 to rename, Enter to go there, Up and Down to
// move, Right to unfold (or, unfolded, to go to the first entry under it), Left to fold (or to go to the entry above)
function tocKeys(e) {
  if (!outline.length || bmRename || e.target !== tocList) return;
  const k = e.key,
    rows = shownEntries(),
    ids = rows.map((x) => x.id),
    one = bmAnchor != null && bmPicked.has(bmAnchor) ? bmAnchor : [...bmPicked][0];
  const stepTo = (to) => {
    pickRow(to);
    goTo(to);
    const r = rowOf(to.id);
    if (r) r.scrollIntoView({ block: 'nearest' });
  };
  let done = true;
  if (k === 'Tab' && bmPicked.size && canBook()) shiftPicked(e.shiftKey);
  else if ((k === 'Delete' || k === 'Backspace') && bmPicked.size && canBook()) deleteBookmarks();
  else if (k === 'F2' && bmPicked.size === 1 && canBook()) startRename(one);
  else if (k === 'Enter' && one != null) goTo(outline.find((x) => x.id === one));
  else if (k === '*' && one != null) {
    // * opens every entry beside this one, as a tree does (WAI-ARIA tree view)
    const i = outline.findIndex((x) => x.id === one),
      up = ancestorsOf(outline, i)[0],
      d = outline[i].depth,
      from = up == null ? 0 : outline.findIndex((x) => x.id === up) + 1,
      to = up == null ? outline.length : subtreeEnd(outline, from - 1),
      sibs = outline.slice(from, to).filter((x) => x.depth === d);
    const was = rowsNow(),
      before = new Set(tocRows.map((b) => b.__t.id));
    sibs.forEach((x) => bmHeld.delete(x.id));
    bmShut = new Set([...bmShut].filter((id) => !sibs.some((x) => x.id === id)));
    drawToc();
    glideRows(was);
    fadeInRows(before);
  } else if ((k === 'ArrowRight' || k === 'ArrowLeft') && one != null && !modKey(e) && !e.shiftKey && !e.altKey) {
    const i = outline.findIndex((x) => x.id === one),
      kids = i >= 0 && hasKids(outline, i),
      shut = bmShut.has(one);
    if (k === 'ArrowRight') {
      if (kids && shut) setFold(one, false);
      else if (kids) stepTo(outline[i + 1]);
    } else if (kids && !shut) setFold(one, true);
    else {
      const up = i >= 0 ? ancestorsOf(outline, i)[0] : null;
      if (up != null) stepTo(outline.find((x) => x.id === up));
    }
  } else if ((k === 'ArrowDown' || k === 'ArrowUp') && !modKey(e)) {
    const at = one == null ? (k === 'ArrowDown' ? -1 : ids.length) : ids.indexOf(one),
      to = rows[clamp(at + (k === 'ArrowDown' ? 1 : -1), 0, ids.length - 1)];
    if (e.shiftKey && bmAnchor != null) {
      const a = ids.indexOf(bmAnchor),
        b = ids.indexOf(to.id);
      bmPicked = new Set(ids.slice(Math.min(a, b), Math.max(a, b) + 1));
      paintPicks();
    } else {
      pickRow(to);
      goTo(to);
    }
    const r = rowOf(to.id);
    if (r) r.scrollIntoView({ block: 'nearest' });
  } else if (k === 'Escape' && bmPicked.size) {
    bmPicked = new Set();
    paintPicks();
  } else if (modKey(e) && k.toLowerCase() === 'a') {
    bmPicked = new Set(ids);
    paintPicks();
  } else done = false;
  if (!done) return;
  e.preventDefault();
  e.stopPropagation();
}
// a row's own menu, at the pointer: what the keys do, named with them
function tocMenu(e) {
  const b = e.target.closest && e.target.closest('.toc-row');
  if (!outline.length || !b || b.__t.id == null || bmRename) return;
  e.preventDefault();
  if (!canBook()) return;
  if (!bmPicked.has(b.__t.id)) pickRow(b.__t);
  tocList.focus({ preventScroll: true });
  const key = outlineKey(outline),
    items = [];
  if (bmPicked.size === 1) items.push({ value: 'rename', label: '重命名…', hint: keyLabel('F2') });
  if (outlineKey(shifted(false)) !== key) items.push({ value: 'in', label: '降级', hint: keyLabel('Tab') });
  if (outlineKey(shifted(true)) !== key) items.push({ value: 'out', label: '升级', hint: keyLabel('Shift+Tab') });
  if (items.length) items.push({ sep: true });
  items.push({ value: 'delete', label: '删除', hint: keyLabel(os({ windows: 'Delete', mac: 'Backspace' })) });
  const x = e.clientX,
    y = e.clientY,
    at = {
      getBoundingClientRect: () => ({ left: x, top: y, right: x, bottom: y, width: 0, height: 0 }),
      contains: () => false,
    };
  shell.openPop(
    at,
    items,
    (v) => {
      if (v === 'rename') startRename([...bmPicked][0]);
      else if (v === 'in') shiftPicked(false);
      else if (v === 'out') shiftPicked(true);
      else if (v === 'delete') deleteBookmarks();
    },
    { at: [x, y] }
  );
}
tocPanel.addEventListener('keydown', tocKeys);
tocPanel.addEventListener('contextmenu', tocMenu);
tocPanel.addEventListener('dblclick', (e) => {
  const b = e.target.closest && e.target.closest('.toc-row');
  if (outline.length && b && b.__t.id != null) startRename(b.__t.id);
});

// dragging a row: it rides on the pointer and the others make room, as Archive's rows do; let go, the picked rows and
// those under them go there, at the level of the place (bookmarks.js, moveTo)
tocPanel.addEventListener('pointerdown', (e) => {
  const b = e.target.closest && e.target.closest('button.toc-row');
  if (e.button || bmDrag || bmRename || !b || b.__t.id == null || !canBook()) return;
  bmDrag = { id: b.__t.id, sx: e.clientX, sy: e.clientY, pid: e.pointerId, moved: false };
});
addEventListener('pointermove', (e) => {
  const d = bmDrag;
  if (!d || e.pointerId !== d.pid) return;
  if (!d.moved) {
    if (Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 5) return;
    startRowDrag(d, e);
  }
  d.last = { x: e.clientX, y: e.clientY };
  moveRowDrag(d);
});
addEventListener('pointerup', (e) => {
  const d = bmDrag;
  if (!d || e.pointerId !== d.pid) return;
  bmDrag = null;
  if (d.moved) endRowDrag(d, true);
});
addEventListener('pointercancel', (e) => {
  const d = bmDrag;
  if (!d || e.pointerId !== d.pid) return;
  bmDrag = null;
  if (d.moved) endRowDrag(d, false);
});
function startRowDrag(d, e) {
  d.moved = true;
  if (!bmPicked.has(d.id)) pickRow(outline.find((x) => x.id === d.id));
  d.before = outline;
  d.now = outline;
  const heads = headsOf(outline, bmPicked);
  d.group = new Set(heads.flatMap((i) => outline.slice(i, subtreeEnd(outline, i)).map((x) => x.id)));
  const r = rowOf(d.id);
  d.grabY = r ? e.clientY - r.getBoundingClientRect().top : 0;
  if (r) r.classList.add('lifted');
  try {
    tocPanel.setPointerCapture(d.pid);
  } catch {
    /* the pointer is already gone */
  }
  tocList.focus({ preventScroll: true });
  scrollRowsNear(d);
}
function moveRowDrag(d) {
  const p = d.last,
    rest = tocRows.filter((b) => !d.group.has(b.__t.id));
  // the place among the rows that stay: after every row whose middle is above the pointer
  let at = 0;
  rest.forEach((b, k) => {
    const r = b.getBoundingClientRect();
    if (r.top + r.height / 2 < p.y) at = k + 1;
  });
  // `at` counts rows shown; a folded entry's hidden children go with it, so the place is after them
  const others = d.before.filter((x) => !d.group.has(x.id)),
    next = moveTo(d.before, bmPicked, placeAfter(others, bmShut, at), bmShut);
  if (outlineKey(next) !== outlineKey(d.now)) {
    const was = rowsNow();
    d.now = next;
    // the same rows, in the new order and at the new levels (a folded entry's children have none)
    for (const t of next) {
      const b = rowOf(t.id);
      if (!b) continue;
      b.__t = t;
      b.style.paddingLeft = 12 + t.depth * 14 + 'px';
      tocList.appendChild(b);
    }
    tocRows = next.map((t) => rowOf(t.id)).filter(Boolean);
    glideRows(was, d.id);
    markToc();
  }
  const r = rowOf(d.id);
  if (r) {
    const lt = tocList.getBoundingClientRect().top - tocList.scrollTop + r.offsetTop;
    r.style.transform = `translate(0, ${p.y - d.grabY - lt}px)`;
  }
}
// near the top or the bottom of the list it scrolls, faster the nearer
function scrollRowsNear(d) {
  if (d !== bmDrag) return;
  if (d.last && tocList) {
    const b = tocList.getBoundingClientRect(),
      up = b.top + 24 - d.last.y,
      down = d.last.y - (b.bottom - 24);
    const by = up > 0 ? -Math.min(12, up / 2) : down > 0 ? Math.min(12, down / 2) : 0;
    if (by) {
      tocList.scrollTop += by;
      moveRowDrag(d);
    }
  }
  requestAnimationFrame(() => scrollRowsNear(d));
}
// a click ends every drag: the one that ends this one isn't a click on a row
function swallowRowClick() {
  const stop = (e) => {
    e.stopPropagation();
    e.preventDefault();
  };
  addEventListener('click', stop, { capture: true, once: true });
  setTimeout(() => removeEventListener('click', stop, { capture: true }), 0);
}
function endRowDrag(d, dropped) {
  try {
    tocPanel.releasePointerCapture(d.pid);
  } catch {
    /* already let go */
  }
  swallowRowClick();
  const r0 = rowOf(d.id),
    from = r0 && r0.getBoundingClientRect();
  if (r0) {
    r0.classList.remove('lifted');
    r0.style.transform = '';
  }
  // let go: the order the drag made, or given up, the one before; the rows glide from where the drag left them
  const was = rowsNow(),
    changed = dropped && outlineKey(d.now) !== outlineKey(d.before);
  outline = changed ? d.now : d.before;
  drawToc();
  glideRows(was, d.id);
  if (changed) commit();
  const r1 = rowOf(d.id);
  if (r1 && from && !reduce) {
    const b = r1.getBoundingClientRect();
    r1.animate([{ transform: `translateY(${from.top - b.top}px)` }, { transform: 'none' }], MOVE);
  }
}
// the file's own bookmarks: each one's page among the pages opened, its destination as the file wrote it (in the
// page's user space) and how far down the page that is; one that opens a web address keeps the address. A bookmark that
// leads to neither (another file, a named action) isn't listed; the ones under it are.
async function readOutline(doc) {
  const out = [],
    walk = async (items, depth) => {
      for (const it of items || []) {
        let pg = null,
          dest = null;
        try {
          const d = typeof it.dest === 'string' ? await doc.getDestination(it.dest) : it.dest;
          if (Array.isArray(d) && d[0] != null) {
            const n = (typeof d[0] === 'number' ? d[0] : await doc.getPageIndex(d[0])) + 1;
            pg = pages.find((p) => p.src.doc === doc && p.src.n === n) || null;
            const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
            dest = [(d[1] && d[1].name) || 'Fit', ...d.slice(2).map(num)];
          }
        } catch {
          pg = null;
        }
        const url = !pg && it.url && isWebAddress(it.url) ? it.url : '';
        if (pg || url) {
          const c = it.color && [...it.color].map((v) => v / 255);
          out.push({
            id: ++bmSerial,
            title: String(it.title || ''),
            depth,
            key: pg,
            dest: pg ? dest : null,
            y: pg ? destY(dest, pg.vt, pg.h) : 0,
            url,
            // a negative /Count lists it closed; without one, or positive, it is open
            open: !(it.count < 0),
            color: c && c.some((v) => v > 0) ? c : null,
            style: (it.italic ? 1 : 0) | (it.bold ? 2 : 0),
          });
        }
        await walk(it.items, depth + 1);
      }
    };
  await walk(await doc.getOutline(), 0);
  return normalize(out);
}

// ---------- find: laid out as DotAny Text's, with the same two highlights ----------
const findBox = el('div', 'cfind');
findBox.setAttribute('role', 'search');
const findWrap = el('span', 'fi'),
  findIn = document.createElement('input');
findIn.type = 'text';
findIn.id = 'findText';
findIn.placeholder = '查找';
findIn.spellcheck = false;
findIn.autocomplete = 'off';
findWrap.appendChild(findIn);
const findCount = el('span', 'f-count dyn');
const fBtn = (id, n, tip, run) => {
  const b = el('button', 'f-b');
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
const fRow = el('div', 'f-row');
fRow.append(
  findWrap,
  findCount,
  fBtn('findPrev', 'up', '上一个', () => stepFind(-1)),
  fBtn('findNext', 'down', '下一个', () => stepFind(1)),
  fBtn('findClose', 'close', '关闭', () => closeFind())
);
findBox.appendChild(fRow);
shell.place(findBox);
shell.translates(findBox);
inkfall(findIn);
// What was found is kept page by page: { pg, raw, at, n, early, places }, `raw` being the page's text, `at` where each
// match starts in it folded (find.js) and `n` how many matches there are before this page's. The search goes from the page being read
// to the end and then on from the start, so the pages before it are found last (`early`) and listed first.
let foundEarly = [],
  foundLate = [],
  foundOn = new Map(),
  // the match shown: the k-th of a page's
  hitAt = null,
  findQ = '',
  findToken = 0,
  finding = false,
  // how many pages have been looked through, of how many
  findDone = [0, 0];
const lastN = (a) => (a.length ? a[a.length - 1].n + a[a.length - 1].at.length : 0);
const hitCount = () => lastN(foundEarly) + lastN(foundLate);
const hitIndex = ({ f, k }) => (f.early ? 0 : lastN(foundEarly)) + f.n + k;
function hitOf(i) {
  const e = lastN(foundEarly),
    a = i < e ? foundEarly : foundLate,
    j = i < e ? i : i - e;
  let lo = 0,
    hi = a.length - 1;
  while (lo < hi) {
    const m = (lo + hi + 1) >> 1;
    if (a[m].n <= j) lo = m;
    else hi = m - 1;
  }
  return a[lo] ? { f: a[lo], k: j - a[lo].n } : null;
}
// each page's words, read the first time a search comes by: from the file, without building the page
let findWords = new WeakMap();
async function pageWords(pg) {
  const kept = findWords.get(pg);
  // a paragraph edited here stands in the page's words only as they are built over it
  if (pg.marks.some((m) => m.t === 'edit' && m.text)) {
    await buildText(pg);
    const raw = wordsOver(pg).raw;
    if (!pg.seen && !pg.canvas) dropText(pg);
    return { raw, text: fold(raw).text };
  }
  if (kept) return kept;
  const page = await pg.src.doc.getPage(pg.src.n),
    got = await page.getTextContent({ includeMarkedContent: true, disableNormalization: true }),
    raw = wordsOf(got.items),
    w = { raw, text: fold(raw).text };
  findWords.set(pg, w);
  if (!pg.seen && !pg.canvas) page.cleanup();
  return w;
}
function openFind() {
  if (pagesMode) leavePages();
  if (tool) setTool('');
  shell.closeAll();
  infoBtn.setAttribute('aria-pressed', 'false');
  renderPanel();
  findBox.classList.add('on');
  findBtn.setAttribute('aria-pressed', 'true');
  const s = selected();
  if (s && s.text.length < 80) findIn.value = s.text.trim();
  // the words of the last search are still there: so is what they find
  if (findIn.value.trim()) runFind();
  setTimeout(() => {
    findIn.focus();
    findIn.select();
  }, 30);
}
function forgetFound() {
  findToken++;
  const was = [...foundOn.keys()];
  foundEarly = [];
  foundLate = [];
  foundOn = new Map();
  hitAt = null;
  findQ = '';
  finding = false;
  hitRows.forEach((b) => b.remove());
  hitRows.clear();
  return was;
}
function closeFind() {
  if (!findBox.classList.contains('on')) return false;
  findBox.classList.remove('on');
  findBtn.setAttribute('aria-pressed', 'false');
  findIn.blur();
  forgetFound().forEach((pg) => pg.gone || drawMarks(pg));
  showHits(false);
  return true;
}
// The words built over a page and in its edited paragraphs, in the order the page reads: the text, and for each of its
// characters where it stands ([text node or edited paragraph, offset]; null for the end of a line).
function wordsOver(pg) {
  const w = document.createTreeWalker(pg.tl, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  let raw = '';
  const map = [];
  // an edited paragraph's words stand where its old words were (they're gone from the text layer), so a match
  // is found in them in the order the page reads; one whose old words aren't found there comes last
  const edits = pg.marks.filter((m) => m.t === 'edit' && m.text),
    put = new Set();
  const putEdit = (m) => {
    put.add(m);
    for (let i = 0; i < m.text.length; i++) map.push([m, i]);
    raw += m.text;
  };
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    if (n.nodeType !== Node.TEXT_NODE) {
      if (n.tagName === 'BR') {
        map.push(null);
        raw += '\n';
      }
      continue;
    }
    if (n.parentElement.classList.contains('gone')) {
      const m = put.size < edits.length ? editAt(pg, n.parentElement, edits) : null;
      if (m && !put.has(m)) putEdit(m);
      continue;
    }
    for (let i = 0; i < n.nodeValue.length; i++) map.push([n, i]);
    raw += n.nodeValue;
  }
  edits.forEach((m) => put.has(m) || putEdit(m));
  return { raw, map };
}
// where each match of `q` (folded) stands on a page whose words are built: one list of rects ([x, y, w, h] in the page's
// coordinates) per match
function rectsIn(pg, q) {
  const { raw, map } = wordsOver(pg),
    { text, at } = fold(raw);
  return matchesIn(text, q).map((i) => {
    const from = at[i],
      to = at[i + q.length - 1],
      a = map[from],
      b = map[to];
    if (a[0] instanceof Node && b[0] instanceof Node) {
      const r = document.createRange(),
        spans = new Set();
      r.setStart(a[0], a[1]);
      r.setEnd(b[0], b[1] + 1);
      for (let j = from; j <= to; j++) if (map[j] && map[j][0] instanceof Node) spans.add(map[j][0].parentElement);
      return textRects(r, pg, spans);
    }
    // a match running from an edited paragraph into the page's own words has no place of its own
    return a[0] === b[0] ? editRects(a[0], a[1], b[1] + 1) : [];
  });
}
// Where `q` stands on a page, whatever its case, as find sees it.
async function hitsOn(pg, q) {
  await buildText(pg);
  return rectsIn(pg, fold(q).text).filter((r) => r.length);
}
// The places of a page's matches, once its words are built (buildText then draws them).
function placesOf(f) {
  if (!f.places && texted.has(f.pg)) f.places = rectsIn(f.pg, findQ);
  return f.places || [];
}
// a plain task between two pieces of work, so typing, scrolling and drawing never wait for a long file
const breathe = () => new Promise((r) => setTimeout(r));
const AHEAD = 4;
async function runFind() {
  const was = forgetFound(),
    token = findToken,
    q = fold(findIn.value.trim()).text;
  findQ = q;
  was.forEach(drawMarks);
  if (!q) return syncFound();
  const all = pages.filter((p) => p.src.doc),
    from = Math.max(
      0,
      all.findIndex((p) => indexOfPage(p) >= nowAt)
    ),
    order = [...all.slice(from), ...all.slice(0, from)],
    ahead = [];
  finding = true;
  findDone = [0, order.length];
  let worked = performance.now(),
    told = 0;
  for (let i = 0; i < order.length; i++) {
    while (ahead.length < AHEAD && i + ahead.length < order.length)
      // a page that can't be read has no words
      ahead.push(pageWords(order[i + ahead.length]).catch(() => ({ raw: '', text: '' })));
    const { raw, text } = await ahead.shift(),
      now = performance.now();
    if (token !== findToken) return;
    if (now - worked > 12) {
      if (now - told > 100) {
        syncFound();
        told = now;
      }
      await breathe();
      if (token !== findToken) return;
      worked = performance.now();
    }
    findDone[0] = i + 1;
    const at = matchesIn(text, q);
    if (!at.length) continue;
    const early = i >= order.length - from,
      into = early ? foundEarly : foundLate,
      f = { pg: order[i], raw, at, n: lastN(into), early, places: null };
    into.push(f);
    foundOn.set(f.pg, f);
    if (texted.has(f.pg)) drawMarks(f.pg);
    if (!hitAt) {
      hitAt = { f, k: 0 };
      showHit();
    }
  }
  finding = false;
  syncFound();
}
function syncFound() {
  const n = hitCount(),
    q = findQ;
  findCount.textContent = !q ? '' : n ? `${hitIndex(hitAt) + 1}/${n}` : finding ? '' : T('无匹配结果');
  findBox.classList.toggle('none', !!q && !finding && !n);
  // the list stays while a search that will fill it goes on, so typing doesn't make the pages come and go
  showHits(n > 0 || (finding && hitPanel.classList.contains('on')));
  drawHits();
}
async function showHit() {
  const { f, k } = hitAt,
    pg = f.pg;
  syncFound();
  revealHit();
  // a page not built yet: where the match stands is known once its words are
  if (!f.places) {
    try {
      await buildText(pg);
    } catch {
      /* the page itself is shown */
    }
    if (!hitAt || hitAt.f !== f || hitAt.k !== k) return;
  }
  drawMarks(pg);
  // a jump to a match shows its bookmark, even on the page already shown
  bmSeenAt = -1;
  markToc();
  const r = pg.el.getBoundingClientRect(),
    at = placesOf(f)[k],
    y = at && at[0] ? at[0][1] * zFor(pg) : 0,
    top = stage.getBoundingClientRect().top,
    screen = r.top + y;
  if (screen < top + 90 || screen > top + stage.clientHeight - 120)
    glideTo(stage.scrollTop + screen - top - stage.clientHeight * 0.36);
}
function goHit(i) {
  const next = hitOf(i),
    old = hitAt;
  if (!next) return;
  hitAt = next;
  if (old && old.f !== next.f) drawMarks(old.f.pg);
  showHit();
}
function stepFind(d) {
  const n = hitCount();
  if (n && hitAt) goHit((hitIndex(hitAt) + d + n) % n);
}
// ---------- what was found, listed on the right: the words around each match, and its page. The rows are the contents'.
// Only the rows in view are there: a common word is found tens of thousands of times in a long book.
const HIT_H = 50,
  HIT_STEP = 52,
  // the tallest a browser lays out is about 33 million px
  HITS_MOST = 600000;
const hitDone = el('span', 'hit-done dyn'),
  hitList = el('div', 'toc-list'),
  hitRoom = el('div', 'hit-room'),
  hitPill = el('i', 'toc-pl'),
  hitRows = new Map();
{
  const head = el('div', 'toc-head');
  head.append(el('h3', '', '查找结果'), hitDone);
  hitList.id = 'hitList';
  hitList.setAttribute('role', 'listbox');
  hitRoom.appendChild(hitPill);
  hitList.appendChild(hitRoom);
  hitPanel.append(head, hitList);
  shell.translates(head);
}
let hitsBefore = 0;
function showHits(on) {
  if (hitPanel.classList.contains('on') === on) return;
  hitPanel.classList.toggle('on', on);
  if (on) hitList.scrollTop = 0;
  syncPads();
}
function hitRow(i) {
  const { f, k } = hitOf(i),
    b = el('button', 'toc-row hit'),
    t = el('span', 'hit-t'),
    word = el('b');
  b.type = 'button';
  b.tabIndex = -1;
  b.dataset.file = '';
  b.setAttribute('role', 'option');
  f.map ||= fold(f.raw).at;
  const [before, match, after] = around(f.raw, f.map[f.at[k]], f.map[f.at[k] + findQ.length - 1] + 1);
  word.textContent = match;
  t.append(before, word, after);
  b.append(t, el('span', 'hit-p', String(indexOfPage(f.pg) + 1)));
  b.addEventListener('mousedown', (e) => e.preventDefault());
  b.addEventListener('click', () => {
    sound();
    goHit(hitIndex({ f, k }));
  });
  b.__h = { f, k };
  return b;
}
function drawHits() {
  if (!hitPanel.classList.contains('on')) return;
  const n = Math.min(hitCount(), HITS_MOST),
    e = lastN(foundEarly);
  hitDone.textContent = finding ? Math.floor((findDone[0] / findDone[1]) * 100) + '%' : '';
  hitRoom.style.height = Math.max(0, n * HIT_STEP - 2) + 'px';
  // matches found before the ones listed push them down: the list goes along, and the rows in view stay where they are
  const moved = e !== hitsBefore;
  if (e > hitsBefore) hitList.scrollTop += (e - hitsBefore) * HIT_STEP;
  hitsBefore = e;
  const cur = hitAt ? hitIndex(hitAt) : -1;
  hitPill.style.transition = moved ? 'none' : '';
  hitPill.style.opacity = cur >= 0 ? 1 : 0;
  if (cur >= 0) {
    hitPill.style.transform = `translateY(${cur * HIT_STEP}px)`;
    hitPill.style.height = HIT_H + 'px';
  }
  if (moved) void hitPill.offsetHeight;
  const first = Math.max(0, Math.floor(hitList.scrollTop / HIT_STEP) - 3),
    last = Math.min(n, Math.ceil((hitList.scrollTop + hitList.clientHeight) / HIT_STEP) + 3),
    keep = new Set();
  for (let i = first; i < last; i++) {
    const h = hitOf(i),
      key = indexOfPage(h.f.pg) + ':' + h.k;
    keep.add(key);
    let b = hitRows.get(key);
    if (!b) {
      b = hitRow(i);
      hitRows.set(key, b);
      hitRoom.appendChild(b);
    }
    b.style.top = i * HIT_STEP + 'px';
    b.setAttribute('aria-current', String(i === cur));
    b.setAttribute('aria-selected', String(i === cur));
  }
  for (const [key, b] of hitRows)
    if (!keep.has(key)) {
      b.remove();
      hitRows.delete(key);
    }
}
// the row of the match shown stays in view
function revealHit() {
  if (!hitAt || !hitPanel.classList.contains('on')) return;
  const y = hitIndex(hitAt) * HIT_STEP,
    view = hitList.clientHeight;
  if (y < hitList.scrollTop) hitList.scrollTop = Math.max(0, y - HIT_STEP);
  else if (y + HIT_H > hitList.scrollTop + view) hitList.scrollTop = y + HIT_H + HIT_STEP - view;
  drawHits();
}
hitList.addEventListener('scroll', () => drawHits(), { passive: true });
new ResizeObserver(() => drawHits()).observe(hitList);
const findSoon = () => {
  clearTimeout(runFind.t);
  runFind.t = setTimeout(runFind, 140);
};
// what is being composed isn't what is looked for yet: the words are, once they are chosen
findIn.addEventListener('input', (e) => {
  if (!e.isComposing) findSoon();
});
findIn.addEventListener('compositionend', findSoon);
findIn.addEventListener('keydown', (e) => {
  e.stopPropagation();
  if (e.isComposing) return;
  if (e.key === 'Enter' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    stepFind(e.key === 'ArrowUp' || (e.key === 'Enter' && e.shiftKey) ? -1 : 1);
  } else if (e.key === 'Escape') closeFind();
});
findBtn.addEventListener('click', () => {
  sound();
  if (!closeFind()) openFind();
});

const syncCount = () => {
  countEl.textContent = T('{n} 页 · {size}', { n: pages.length, size: money(fileSize) });
};

// ---------- a page drawn whole as a picture: for PNG and JPG, for Word's scans, and for a page with a redaction ----------
// Everything on it goes in: the page, its annotations, the form's values, and the marks, with redactions in their colours
// upright: the page as it stands in the file, not as it was turned in the window (Word's pictures sit among its words)
// clip: only this part of the page ({ x, y, w, h } in its units), for the snapshot tool
async function pagePicture(pg, k, { white = true, upright = false, clip = null, numbered = true } = {}) {
  await takeUp(pg);
  const box = clip || { x: 0, y: 0, w: pg.w, h: pg.h },
    c = document.createElement('canvas'),
    W = Math.max(1, Math.round(box.w * k)),
    H = Math.max(1, Math.round(box.h * k)),
    dx = -box.x * k,
    dy = -box.y * k;
  c.width = W;
  c.height = H;
  const g = c.getContext('2d');
  if (white) {
    g.fillStyle = '#FFFFFF';
    g.fillRect(0, 0, W, H);
  }
  if (pg.src.img) g.drawImage(pg.src.img, dx, dy, pg.w * k, pg.h * k);
  else if (pg.src.doc) {
    const page = await pg.src.doc.getPage(pg.src.n);
    await page.render({
      canvasContext: g,
      viewport: page.getViewport({ scale: k }),
      // the part asked for moved to the canvas's corner; PDF.js applies it before the page's own
      transform: clip ? [1, 0, 0, 1, dx, dy] : null,
      annotationMode: pdfjs.AnnotationMode.ENABLE_FORMS,
    }).promise;
  }
  if (pg.src.doc) await fieldsNow(pg).catch(() => {});
  g.save();
  g.translate(dx, dy);
  g.scale(k, k);
  const ff = fontText();
  for (const f of pg.fieldsInfo || []) {
    if (f.kind === 'text') {
      const v = f.value();
      if (!v) continue;
      const s = Math.min(f.h * 0.62, 12);
      g.fillStyle = INK;
      g.font = `400 ${s}px ${ff}`;
      g.textBaseline = 'middle';
      g.fillText(v, f.x + 2, f.y + f.h / 2, f.w - 4);
    } else if (f.kind === 'check' && f.value()) {
      g.strokeStyle = INK;
      g.lineWidth = Math.max(1, f.w / 8);
      g.lineCap = g.lineJoin = 'round';
      const sx = f.w / 24,
        sy = f.h / 24;
      g.beginPath();
      g.moveTo(f.x + 4 * sx, f.y + 12 * sy);
      g.lineTo(f.x + 9 * sx, f.y + 17 * sy);
      g.lineTo(f.x + 20 * sx, f.y + 6 * sy);
      g.stroke();
    }
  }
  for (const m of pg.marks) {
    if (inFile(pg, m)) continue;
    if (m.t === 'hl' && isLine(m)) {
      g.fillStyle = hlHex(m.color);
      m.rects.forEach((r) => g.fillRect(...lineOn(m.kind, r)));
    } else if (m.t === 'hl') {
      g.save();
      g.globalAlpha = hlStrength(m.color);
      g.globalCompositeOperation = 'multiply';
      g.fillStyle = hlHex(m.color);
      m.rects.forEach((r) => g.fillRect(r[0], r[1], r[2], r[3]));
      g.restore();
    } else if (m.t === 'brush' && (m.w || m.edge)) {
      g.fillStyle = m.color;
      g.fill(new Path2D(closedPath(edgeOf(m))));
    } else if (m.t === 'brush') {
      g.strokeStyle = m.color;
      g.lineWidth = m.size;
      g.lineCap = g.lineJoin = 'round';
      g.stroke(new Path2D(smooth(m.pts)));
    } else if (m.t === 'text') {
      g.fillStyle = m.color;
      g.font = `${m.bold ? 700 : 400} ${m.size}px ${m.font ? noteFace(m) : ff}`;
      g.textBaseline = 'middle';
      g.fillText(m.words, m.x, m.y + m.size * 0.6);
    } else if (m.t === 'box') {
      if (m.fill) {
        g.fillStyle = m.fill;
        g.fillRect(m.x, m.y, m.w, m.h);
      }
      if (m.stroke) {
        g.strokeStyle = m.stroke;
        g.lineWidth = m.size;
        g.lineJoin = 'miter';
        g.strokeRect(m.x, m.y, m.w, m.h);
      }
    } else if (m.t === 'redact') {
      paintRedact(g, m);
    } else if (m.t === 'sign') {
      if (m.sig.img) {
        const i = new Image();
        i.src = m.sig.img;
        await i.decode().catch(() => {});
        g.drawImage(i, m.x, m.y, m.w, m.h);
      } else {
        g.save();
        g.translate(m.x, m.y);
        g.scale(m.w / m.sig.w, m.h / m.sig.h);
        g.strokeStyle = INK;
        g.lineWidth = 2.4;
        g.lineCap = g.lineJoin = 'round';
        m.sig.strokes.forEach((a) => g.stroke(new Path2D(smooth(a))));
        g.restore();
      }
    } else if (m.t === 'edit') {
      g.fillStyle = '#FFFFFF';
      g.fillRect(m.ox - 1, m.oy - 1, m.ow + 2, m.oh + 3);
      g.fillStyle = m.color;
      g.font = `${m.bold ? 700 : 400} ${m.size}px ${m.fonts && m.fonts.length ? editFont(m) : m.serif ? "'Noto Serif SC', serif" : ff}`;
      g.letterSpacing = (m.tc || 0) + 'px';
      g.wordSpacing = (m.tw || 0) + 'px';
      g.textBaseline = 'alphabetic';
      for (const l of blockLines(m)) g.fillText(l.text, l.x, l.y);
    }
  }
  const num = numbered && numberOn(pg);
  if (num && num.words) {
    g.translate(num.x, num.y);
    g.rotate((num.angle * Math.PI) / 180);
    g.fillStyle = INK;
    g.font = `400 ${num.size}px ${ff}`;
    g.textBaseline = 'middle';
    g.fillText(num.words, 0, 0);
  }
  g.restore();
  const r = upright ? 0 : ((pg.rot % 360) + 360) % 360;
  if (!r) return c;
  const t = document.createElement('canvas');
  t.width = r % 180 ? H : W;
  t.height = r % 180 ? W : H;
  const tg = t.getContext('2d');
  tg.translate(t.width / 2, t.height / 2);
  tg.rotate((r * Math.PI) / 180);
  tg.drawImage(c, -W / 2, -H / 2);
  return t;
}
const blobOf = (c, type, q) => new Promise((ok) => c.toBlob(ok, type, q));

// ---------- printing goes through the system window: each page drawn whole as a picture, as PNG and JPG are ----------
// What is on screen goes on paper: the marks, the form's values, the edited words, redactions black. A file that may only
// be printed roughly (its permissions) is drawn at 150 dots to the inch instead of 200. The pictures are only loaded, not
// decoded here: a long file decoded at once would hold every page's pixels in memory
const printSheet = el('div', 'print-sheet'),
  printPage = document.createElement('style');
document.body.appendChild(printSheet);
document.head.appendChild(printPage);
let printing = false;
const clearPrint = () => {
  printSheet.querySelectorAll('img').forEach((i) => URL.revokeObjectURL(i.src));
  printSheet.textContent = '';
};
addEventListener('afterprint', clearPrint);
async function printFile() {
  if (!opened || printing) return;
  if (!rights.print) {
    say('该文档的权限设置不允许打印。');
    return;
  }
  settleTyping();
  printing = true;
  if (pages.length > 8) say('正在准备打印…');
  const k = (rights.print_hq ? 200 : 150) / 72;
  let wide = 0;
  try {
    clearPrint();
    for (const pg of pages) {
      const c = await pagePicture(pg, k);
      if (c.width > c.height) wide++;
      const img = new Image();
      img.src = URL.createObjectURL(await blobOf(c, 'image/jpeg', 0.92));
      c.width = c.height = 0;
      await new Promise((ok) => {
        img.onload = img.onerror = ok;
      });
      printSheet.appendChild(img);
    }
  } catch {
    clearPrint();
    say('无法准备打印。');
    return;
  } finally {
    printing = false;
  }
  // the paper turns for a file of mostly wide pages; the print window can still turn it back
  printPage.textContent = `@media print { @page { size: ${wide * 2 > pages.length ? 'landscape' : 'auto'}; } }`;
  printWindow();
}

// A replaced paragraph's lines, as the window lays them out: where each line starts and where its baseline sits, so the
// file has the same lines in the same places
const meter = el('div', 'm-edit m-measure');
// the edited paragraph whose old words a struck-out text-layer word sat in
function editAt(pg, span, edits) {
  const r = span.getBoundingClientRect(),
    c = toPage(pg, r.left + r.width / 2, r.top + r.height / 2);
  return edits.find((x) => c.x >= x.ox && c.x <= x.ox + x.ow && c.y >= x.oy && c.y <= x.oy + x.oh) || null;
}
// where characters from..to of a replaced paragraph sit on the page, laid out as it's drawn
function editRects(m, from, to) {
  Object.assign(meter.style, { width: m.w + 2 + 'px', ...editStyle(m) });
  meter.textContent = m.text;
  document.body.appendChild(meter);
  const node = meter.firstChild,
    box = meter.getBoundingClientRect(),
    out = [];
  if (node) {
    const r = document.createRange();
    r.setStart(node, from);
    r.setEnd(node, to);
    for (const c of r.getClientRects()) {
      if (c.width < 0.5) continue;
      out.push([m.x + c.left - box.left, m.y + c.top - box.top, c.width, c.height]);
    }
  }
  meter.remove();
  return out;
}
function blockLines(m) {
  Object.assign(meter.style, { width: m.w + 2 + 'px', ...editStyle(m) });
  meter.textContent = m.text;
  document.body.appendChild(meter);
  const node = meter.firstChild,
    box = meter.getBoundingClientRect(),
    out = [];
  if (node) {
    const r = document.createRange(),
      text = m.text;
    let start = 0,
      top = null,
      left = 0;
    const cs = getComputedStyle(meter);
    textMeter.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    const fm = textMeter.measureText('Hg'),
      asc = fm.fontBoundingBoxAscent,
      desc = fm.fontBoundingBoxDescent;
    const close = (end, isLast) => {
      const s = text.slice(start, end).replace(/\n$/, '');
      if (top != null)
        out.push({
          text: s,
          x: m.x + left - box.left,
          y: m.y + top - box.top + (m.lh - asc - desc) / 2 + asc,
          // a justified line reaches the paragraph's right edge from where it starts (an indented first line starts later)
          width: m.w + 2 - (left - box.left),
          justify: !!m.justify && !isLast && !/\n$/.test(text.slice(start, end)),
        });
    };
    for (let i = 0; i < text.length; i++) {
      if (text[i] === '\n') continue;
      r.setStart(node, i);
      r.setEnd(node, i + 1);
      const rect = r.getClientRects()[0];
      if (!rect) continue;
      const lineTop = Math.round((rect.top - box.top) / m.lh) * m.lh + box.top;
      if (top === null) {
        top = lineTop;
        left = rect.left;
        start = i;
        continue;
      }
      if (lineTop > top + 1) {
        close(i, false);
        top = lineTop;
        left = rect.left;
        start = i;
      }
    }
    close(text.length, true);
  }
  meter.remove();
  return out;
}

// ---------- the save card: as DotAny Image's, with the file's size as a choice of its own ----------
let sizeKey = 'same',
  saveScope = null;
const SIZES = { same: ['原始品质', 1], small: ['均衡压缩', 0.58], least: ['极致压缩', 0.34] };
function drawRows(rows, fmt, again) {
  if (fmt !== 'pdf') return;
  const box = el('div'),
    chips = el('div', 'chips three');
  Object.entries(SIZES).forEach(([k, [t]]) => {
    const b = el('button', 'chip dyn', T(t));
    b.type = 'button';
    b.id = 'size-' + k;
    b.setAttribute('aria-pressed', String(k === sizeKey));
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', () => {
      sound();
      sizeKey = k;
      [...chips.children].forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      again();
      syncNote();
    });
    chips.appendChild(b);
  });
  box.append(el('span', 'side-label dyn', T('文件大小')), chips);
  rows.appendChild(box);
}
// ---------- the open password a save writes: the card's lock ----------
// What the file has (`lockWas`) and what a save writes (`lockNow`): on, with the password typed. A file opened with its
// permissions password may have an open password nobody typed here: its field starts empty, and left empty keeps it. A file
// that limits what can be done takes its permissions password first (the lock asks for it), and keeps its limits.
let lockWas = { on: false, value: '' },
  lockNow = { ...lockWas };
function lockFrom(r, typed) {
  lockWas = { on: !!r.locked, value: r.locked && !r.permissions_password ? typed || '' : '' };
  lockNow = { ...lockWas };
}
const canLock = () => !(rights.encrypted && rights.limited && !rights.permissions_password);
// what the plan asks of the password: null to keep the file's own, '' for none, or the new one
function lockPlan() {
  const { on, value } = lockNow;
  if (!on) return lockWas.on ? { password: '' } : null;
  if (!value || (lockWas.on && value === lockWas.value)) return null;
  return { password: value };
}
// what the card's lock shows for a format: a PDF this window can write, and the file's own password as it stands
function lockFor(fmt) {
  if (fmt !== 'pdf' || captureOut || !rights.writable) return null;
  // a file that limits what can be done: its permissions password first, then the lock is the file's
  if (!canLock()) return { on: false, value: '', held: () => (askPermissions(), true) };
  lockNow.placeholder = lockWas.on && !lockWas.value ? T('输入新密码') : '';
  return lockNow;
}
// the permissions password, asked in the password box over a closed card; the card opens again once it is answered
async function askPermissions() {
  const extract = !!saveScope;
  shell.closeSaveAs();
  let wrong = false;
  for (;;) {
    const pw = await askPassword('', wrong, 'permissions');
    if (pw == null) break;
    const r = pw ? await own.permissionsPassword(pw).catch(() => null) : null;
    if (r) {
      rights = { ...ALL, ...r };
      syncRights();
      break;
    }
    wrong = true;
  }
  if (!opened) return;
  if (extract && pickedPages.size) openExtract();
  else shell.openSaveAs(document.getElementById('saveAs'));
}
const redactedIn = (list_) => list_.some((p) => p.marks.some((x) => x.t === 'redact'));
function noteFor(fmt) {
  const list_ = saveScope || pages;
  if (fmt === 'docx') return 'Word 文档（.docx）；保留页面文字与图像结构，支持在 Word 中继续编辑。';
  if (captureOut) return '';
  if (fmt === 'png' || fmt === 'jpg') return '仅导出当前选中页。';
  if (redactedIn(list_)) return '涂黑区域底层的文字与图像将被永久移除，不可恢复。';
  if (sizeKey !== 'same') return '适度降低文档内插图分辨率，以缩减文件体积。';
  return '';
}
// the note line follows the size chosen, the same way it follows the format
function syncNote() {
  const n = document.getElementById('saveNote');
  if (!n) return;
  const fmt = (document.querySelector('.dlg .sg[aria-pressed="true"]') || {}).dataset?.k || 'pdf';
  const text = T(noteFor(fmt) || '');
  if (n.textContent !== text)
    shell.morph(
      n,
      () => {
        n.textContent = text;
        n.classList.toggle('none', !text);
      },
      () => [n]
    );
}
// pages taken out of the file: the same card, named for the pages, and the window stays on the file
function openExtract() {
  if (!pickedPages.size) return;
  saveScope = pages.filter((p) => pickedPages.has(p));
  // the card hangs from Save As in the top bar
  shell.openSaveAs(document.getElementById('saveAs')).then(() => {
    const nums = saveScope.map((p) => pages.indexOf(p) + 1),
      base = fileName.replace(/\.[^.]+$/, '');
    const i = document.getElementById('saveAsName');
    if (!i) return;
    i.value =
      base + T(' 第{range}页', { range: nums.length > 1 ? nums[0] + '-' + nums[nums.length - 1] : String(nums[0]) });
    i.dispatchEvent(new Event('input'));
    syncNote();
  });
}
new MutationObserver(() => {
  if (document.querySelector('.dlg.on')) return;
  saveScope = null;
  // a snapshot's card closed, saved or not: its rectangle goes with it
  if (captureOut) {
    captureOut = null;
    if (capture) clearCapture();
  }
}).observe(document.querySelector('.dlg'), { attributes: true, attributeFilter: ['class'] });

// what's needed before the Rust side can write: the family's fonts for new words, and pictures of redacted pages
async function fontsReady(plan) {
  const words =
    plan.numbers
    || plan.pages.some((p) => p.number || p.marks.some((m) => m.t === 'edit' || m.t === 'text'))
    || plan.fields.length;
  if (!words) return;
  const have = await own.fontsHeld();
  const want = [
    ['latin', fileSrc('StackSansText-wght.ttf', 'dotfont')],
    ['sans', fileSrc('HarmonyOS_SansSC_Regular.ttf', 'dotfont')],
    ['sans-bold', fileSrc('HarmonyOS_SansSC_Bold.ttf', 'dotfont')],
  ];
  for (const [name, url] of want) {
    if (have.includes(name)) continue;
    try {
      const r = await fetch(url);
      if (r.ok) await own.putFont(name, new Uint8Array(await r.arrayBuffer()));
    } catch {
      /* that font's words fall back to the next */
    }
  }
}
let rasterCache = new Map();
async function rasterFor(pg) {
  // before its marks are read below: the picture is drawn from a copy of the page
  await takeUp(pg);
  const key = JSON.stringify([pg.marks, pg.rot, (pg.fieldsInfo || []).map((f) => f.value())]);
  const was = rasterCache.get(pg);
  if (was && was.key === key) return was.id;
  // 200 dots to the inch: sharp enough to read and print, and nothing of the text under it survives
  // (its number is written over the picture by the save)
  const c = await pagePicture({ ...pg, rot: 0 }, 200 / 72, { numbered: false });
  const blob = await blobOf(c, 'image/jpeg', 0.9),
    id = 'r' + Math.random().toString(36).slice(2);
  await own.stash(id, new Uint8Array(await blob.arrayBuffer()));
  rasterCache.set(pg, { key, id });
  return id;
}
function markOut(m) {
  if (m.t === 'hl') {
    const color = hlHex(m.color),
      quads = m.rects.map(cornersOf);
    if (!isLine(m)) return { t: 'hl', color, strength: hlStrength(m.color), quads };
    // the lines go as they are drawn here, so that the file shows them in the same place
    return { t: m.kind, color, quads, lines: m.rects.map((r) => lineOn(m.kind, r)) };
  }
  // a stroke drawn as handwriting carries its outline: the file's appearance fills it, as the window does
  if (m.t === 'brush') return { t: 'brush', color: m.color, size: m.size, pts: m.pts, outline: edgeOf(m) };
  if (m.t === 'text')
    return {
      t: 'text',
      x: m.x,
      y: m.y,
      words: m.words,
      size: m.size,
      bold: !!m.bold,
      color: m.color,
      font: m.font || null,
    };
  if (m.t === 'box') return { t: 'box', x: m.x, y: m.y, w: m.w, h: m.h, size: m.size, stroke: m.stroke, fill: m.fill };
  if (m.t === 'sign')
    return {
      t: 'sign',
      x: m.x,
      y: m.y,
      w: m.w,
      h: m.h,
      sw: m.sig.w,
      sh: m.sig.h,
      strokes: m.sig.strokes || [],
      img: m.sig.img || null,
    };
  if (m.t === 'edit')
    return {
      t: 'edit',
      ox: m.ox,
      oy: m.oy,
      ow: m.ow,
      oh: m.oh,
      size: m.size,
      bold: !!m.bold,
      serif: !!m.serif,
      color: m.color,
      lines: blockLines(m),
      fonts: m.fonts || [],
      stroke: m.stroke || 0,
      tc: m.tc || 0,
      tw: m.tw || 0,
    };
  return null;
}
async function planOf(list_) {
  if (editing) finishEdit();
  finishBlock();
  const out = [];
  for (const pg of list_) {
    const p = {
      src: Math.max(0, pg.src.sid),
      n: pg.src.n || 0,
      w: pg.w,
      h: pg.h,
      vt: pg.vt,
      rot: ((pg.rot % 360) + 360) % 360,
      blank: !!pg.src.blank,
      marks: [],
    };
    if (pg.marks.some((m) => m.t === 'redact')) p.raster = await rasterFor(pg);
    else {
      // a mark that is in the file as it is now needn't be written; one changed or deleted since comes out of it
      const kept = new Set(pg.marks.filter((m) => asSaved(pg, m)).map((m) => m.saved));
      p.drop = (pg.saved || []).map((m) => m.saved).filter((n) => !kept.has(n));
      p.marks = pg.marks
        .filter((m) => !kept.has(m.saved))
        .map(markOut)
        .filter(Boolean);
    }
    // the number each page has in this window, in pages taken out of the file too
    if (numbers) p.number = numberOn(pg);
    out.push(p);
  }
  const fields = Object.entries(values).map(([k, v]) => {
    const at = k.indexOf('|');
    return { src: +k.slice(0, at), name: k.slice(at + 1), value: v };
  });
  const plan = { pages: out, fields, size: sizeKey },
    lock = lockPlan();
  if (lock) plan.lock = lock;
  // the bookmarks, only when they were changed: otherwise the file's own stay as they are
  // each entry open or closed as the list shows it
  if (outlineKey(outline) !== outlineWas) plan.outline = treeOf(withOpen(outline, bmShut), (e) => list_.indexOf(e.key));
  // how they were made goes with the whole file; pages taken out keep their numbers as part of the page
  if (numbers && list_ === pages) plan.numbers = numbers;
  // the numbers the file came with were taken off it for this window (app.rs): with nothing changed since, the file as
  // it was is what is saved
  const key = JSON.stringify(numbers);
  plan.as_is =
    !!numbersWas
    && key === JSON.stringify(numbersWas)
    && list_ === pages
    && pages.length === docs.get(0).numPages
    && out.every((p, i) => !p.src && p.n === i + 1 && !p.rot && !p.raster && !p.marks.length && !p.drop.length)
    && !fields.length
    && sizeKey === 'same'
    && !plan.lock
    && !plan.outline;
  await fontsReady(plan);
  return plan;
}

// Word: the paragraphs found on each page, changed ones as they read now, and the pictures among them, top to bottom; a
// page without words goes in whole as its picture
async function bookOf() {
  const out = [];
  for (const pg of pages) {
    const p = { w: pg.w, h: pg.h, paras: [] };
    const blocks = pg.src.doc ? await readBlocks(pg) : [];
    const edits = pg.marks.filter((m) => m.t === 'edit');
    let paras = [
      ...blocks
        .filter((k) => !editMark(pg, k.id))
        .map((k) => ({
          y: k.y,
          x: k.x,
          w: k.w,
          h: k.h,
          text: k.text,
          size: k.size,
          bold: !!k.bold,
          serif: !!k.serif,
          color: k.color,
        })),
      ...edits.map((m) => ({
        y: m.y,
        x: m.x,
        w: m.w,
        h: m.h,
        text: m.text,
        size: m.size,
        bold: !!m.bold,
        serif: !!m.serif,
        color: m.color,
      })),
    ].filter((q) => q.text.trim());
    if (paras.length) {
      const pics = pg.src.doc ? await picturesOn(pg) : [];
      // words lying inside a picture (a chart's labels, a caption printed over a photo) are in its picture already
      const inside = (q) =>
        pics.some((b) => q.x >= b.x0 - 2 && q.y >= b.y0 - 2 && q.x + q.w <= b.x1 + 2 && q.y + q.h <= b.y1 + 2);
      paras = [...paras.filter((q) => !inside(q)), ...pics.map((b) => ({ ...b, x: b.x0, y: b.y0 }))];
    }
    paras.sort((a, b) => (Math.abs(a.y - b.y) < 2 ? a.x - b.x : a.y - b.y));
    p.paras = paras.map((q) =>
      q.picture
        ? { text: '', size: 0, picture: q.picture, x: q.x0, w: q.x1 - q.x0, h: q.y1 - q.y0 }
        : { text: q.text, size: Math.round(q.size * 2) / 2, bold: q.bold, serif: q.serif, color: q.color }
    );
    if (!p.paras.length) {
      const c = await pagePicture(pg, 1.5),
        blob = await blobOf(c, 'image/jpeg', 0.85),
        id = 'w' + Math.random().toString(36).slice(2);
      await own.stash(id, new Uint8Array(await blob.arrayBuffer()));
      p.picture = id;
      p.pw = c.width;
      p.ph = c.height;
    }
    out.push(p);
  }
  return { pages: out };
}
// The pictures on a page among its words (pictures.js finds where they are): each cut out of the page drawn whole, as it
// shows, at 3 pixels per point (216 to the inch, sharp in print). Cut from the drawing rather than taken from the file, a
// picture comes out as it looks on the page: cropped, masked, recoloured and turned as the page does it, with the marks
// made over it. Each as a JPEG, handed to the Rust side by id.
const PICTURE_K = 3;
async function picturesOn(pg) {
  let boxes;
  try {
    const page = await pg.src.doc.getPage(pg.src.n),
      vp = page.getViewport({ scale: 1 }),
      ops = await page.getOperatorList({ annotationMode: pdfjs.AnnotationMode.DISABLE });
    boxes = pictureBoxes(ops, pdfjs.OPS, vp.transform, vp.width, vp.height);
  } catch {
    // the page's words still go in
    return [];
  }
  if (!boxes.length) return [];
  const c = await pagePicture(pg, PICTURE_K, { upright: true }),
    out = [];
  for (const b of boxes) {
    const x = Math.floor(b.x0 * PICTURE_K),
      y = Math.floor(b.y0 * PICTURE_K),
      t = document.createElement('canvas');
    t.width = Math.max(1, Math.min(c.width, Math.ceil(b.x1 * PICTURE_K)) - x);
    t.height = Math.max(1, Math.min(c.height, Math.ceil(b.y1 * PICTURE_K)) - y);
    t.getContext('2d').drawImage(c, x, y, t.width, t.height, 0, 0, t.width, t.height);
    const blob = await blobOf(t, 'image/jpeg', 0.9),
      id = 'w' + Math.random().toString(36).slice(2);
    t.width = t.height = 0;
    await own.stash(id, new Uint8Array(await blob.arrayBuffer()));
    out.push({ ...b, picture: id });
  }
  c.width = c.height = 0;
  return out;
}

let pictureCache = null;
async function pictureOf(fmt) {
  const pg = pages[nowAt];
  await takeUp(pg);
  const key = JSON.stringify([nowAt, fmt, pg.marks, pg.rot, numberOn(pg)]);
  if (pictureCache && pictureCache.key === key && pictureCache.pg === pg) return pictureCache.bytes;
  // twice the page's size: a sharp picture for a screen
  const c = await pagePicture(pg, 2),
    blob = await blobOf(c, fmt === 'png' ? 'image/png' : 'image/jpeg', 0.92);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  pictureCache = { key, pg, bytes };
  return bytes;
}
async function estimateFor(fmt) {
  if (!opened) return null;
  try {
    if (captureOut) return captureOut.bytes.length;
    if (fmt === 'png' || fmt === 'jpg') return (await pictureOf(fmt)).length;
    if (fmt === 'docx') {
      const text = pages.reduce((n, p) => n + (p.blocks || []).reduce((m, k) => m + k.text.length * 3, 0), 0);
      return 6000 + text;
    }
    if (!rights.writable) return fileSize;
    return await own.estimatePdf(await planOf(saveScope || pages));
  } catch {
    return null;
  }
}
// what was covered for good the last time the file was written over itself
let burned = '';
const redactKey = () =>
  JSON.stringify(pages.map((p) => p.marks.filter((m) => m.t === 'redact')).filter((a) => a.length));
async function saveHere() {
  settleTyping();
  if (!rights.writable) return shell.openSaveAs(document.getElementById('saveAs'));
  // the words under a redaction leave the only copy there is: asked once for each that is new
  const now = redactKey();
  if (now !== '[]' && now !== burned) {
    const go = await sure({
      question: '保存密文涂黑？',
      follows: '涂黑区域底层的文字与图像将被永久移除，不可恢复。',
      yes: '保存',
    });
    if (!go) return false;
  }
  // the file's own quality, whatever a card left unsaved
  sizeKey = 'same';
  saveScope = null;
  const done = await shell.saveHere('pdf');
  if (done) burned = now;
  return done;
}
async function saveTo(path, fmt) {
  const doc = shell.doc,
    scope = saveScope;
  let r;
  if (captureOut) r = await own.saveBytes(path, captureOut.bytes);
  else if (fmt === 'png' || fmt === 'jpg') r = await own.saveBytes(path, await pictureOf(fmt));
  else if (fmt === 'docx') {
    r = await own.saveDocx(path, await bookOf());
  } else r = await own.savePdf(path, await planOf(scope || pages));
  if (r.status === 'unreadable') return { status: 'failed', kind: 'unreadable' };
  if (r.status !== 'saved') return r;
  if (fmt === 'pdf' && !scope) return r;
  // a picture, a Word document or pages taken out aren't this file: the window stays on it, and the line says where the copy went
  const name = r.name;
  setTimeout(() => shell.setState('已存为', name), 0);
  return { status: 'saved', path: doc.path, name: doc.name, exported: true };
}
// ---------- jobs: what the `dotany` command asks of the open file, answered with the reading, drawing and saving above.
// The window never shows, so nothing here depends on what is on screen: words come from readBlocks, pictures from
// pagePicture (as the PNG export), files from the save plan (as Save As). A file's permissions hold as in the window:
// its words and pictures only where it may be copied from, its pages changed only where it may be assembled.
function jobMay(right, what) {
  if (!rights[right]) throw new JobError('unsupported', 'the file does not allow ' + what);
}
async function jobRead(kit) {
  jobMay('copy', 'copying');
  const parts = [];
  for (const n of kit.pages(pages.length)) parts.push({ n, markdown: pageMarkdown(await readBlocks(pages[n - 1])) });
  return { unit: 'page', total: pages.length, parts };
}
function jobInfo() {
  const facts = { pages: pages.length };
  for (const k of ['title', 'author', 'subject', 'producer']) {
    const v = String(meta_[k] || '').trim();
    if (v) facts[k] = v;
  }
  facts.encrypted = !!rights.encrypted;
  const marks = outline
    .filter((e) => pages.includes(e.key))
    .map((e) => ({ title: e.title, n: pages.indexOf(e.key) + 1, depth: e.depth }));
  if (marks.length) facts.outline = outlineTree(marks);
  const rows = [];
  for (const pg of pages)
    for (const f of pg.fieldsInfo || []) {
      const a = f.a,
        type = a.fieldType === 'Tx' ? 'text' : a.fieldType === 'Ch' ? 'choice' : a.radioButton ? 'radio' : 'checkbox';
      let value;
      if (type === 'checkbox') value = !!f.value();
      else if (type === 'radio') value = f.value() ? a.buttonValue : undefined;
      else value = f.value() || undefined;
      rows.push({ name: a.fieldName, type, value });
    }
  const fields = fieldsOf(rows);
  if (fields.length) facts.fields = fields;
  return facts;
}
async function jobLook(kit) {
  jobMay('copy', 'copying');
  const files = [];
  for (const n of kit.pages(pages.length)) {
    // the PNG export's own picture: the page nowAt points at, at twice its size, on white
    nowAt = n - 1;
    const name = `page-${n}.png`;
    files.push({ n, name, path: await kit.write(name, await pictureOf('png')) });
  }
  return { files };
}
// pages written as Save As writes them, to a file of the job's own; answers how many there are
async function jobWrite(path, list_) {
  const r = await own.savePdf(path, await planOf(list_));
  if (r.status === 'unreadable') throw new JobError('damaged', r.detail || '');
  if (r.status !== 'saved') throw new JobError('failed', r.kind || r.status || '');
  return list_.length;
}
async function jobPages(job, kit) {
  // a list of pages may come as the text the command was given ("1-3,7,10-"): pagesOf reads it as kit.pages does
  const a = job.args || {},
    asked = (v) => (typeof v === 'string' ? (v.trim() ? pagesOf(v, pages.length) : undefined) : v);
  const edit = pageEdit(pages.length, {
    keep: asked(a.keep),
    delete: asked(a.delete),
    rotate: a.rotate && { ...a.rotate, pages: asked(a.rotate.pages) },
  });
  if (edit.bad) throw new JobError('unsupported', edit.bad);
  jobMay('assemble', 'changing its pages');
  // a page turns as the page view's rotate buttons turn it (clockwise, added to the page's own turn)
  const list_ = edit.pages.map(({ n, turn }) => {
    const pg = pages[n - 1];
    pg.rot += turn;
    return pg;
  });
  return { pages: await jobWrite(kit.path('out.pdf'), list_) };
}
async function jobMerge(job, kit) {
  jobMay('assemble', 'adding pages');
  const more = Array.isArray(job.more) ? job.more : [],
    added = more.length ? await own.addSources(more) : [];
  // the Rust side leaves out a file it could not read
  if (added.length !== more.length) throw new JobError('failed', 'a file to add could not be read');
  let list_ = pages;
  for (const f of added) {
    const got = await sourcePages(f);
    if (!got) throw new JobError('password', f.name);
    if (got.bad) throw new JobError(got.bad === 'refused' ? 'unsupported' : 'damaged', f.name);
    list_ = [...list_, ...got.out];
  }
  return { pages: await jobWrite(kit.path('out.pdf'), list_) };
}

// ---------- the edit job: the file changed as a person changes it here, then saved as PDF the way Save As saves it.
// Each change goes through the window's own code: the page view's for pages (removed, turned, pictures added), the
// edit tool's for words (a paragraph opened, its text changed, closed: its fonts read from the page and embedded on
// save), find's for where a text stands and the redaction tool's black boxes over it (a page with one is written as a
// picture, so nothing under it survives), the form's own values, and the save card's file size choice.
const jobRefuse = (detail) => {
  throw new JobError('unsupported', detail);
};
const strings = (v, what) => {
  if (v == null) return null;
  const list = Array.isArray(v) ? v : [v];
  if (!list.every((x) => typeof x === 'string')) jobRefuse(`${what} must be a list of texts.`);
  return list;
};
// the fonts an edited paragraph is measured in, loaded before it is: a font still loading measures as the next one in
// the list, and the lines would break where the saved file's don't
function faceLoaded(x, text) {
  const fam =
    (x.fonts && x.fonts.length ? x.fonts.map(cssName).join(', ') + ', ' : '')
    + (x.serif ? "'Noto Serif SC', serif" : fontText());
  return document.fonts.load(`${x.bold ? 700 : 400} ${x.size}px ${fam}`, text || ' ').catch(() => {});
}
// a paragraph's words changed as the edit tool changes them: opened (its style read from the page first, as opening it
// by hand does), its text put in the box, closed
async function retype(pg, src, text) {
  await faceLoaded(src, src.text);
  const x = markFor(pg, src);
  await styleMark(pg, x);
  await Promise.all([faceLoaded(x, x.text), faceLoaded(x, text)]);
  openBlock(pg, x);
  blockBox.value = text;
  fitBlock();
  finishBlock();
}
async function jobReplace(list, scope) {
  const found = list.map(() => 0),
    changed = list.map(() => 0);
  for (const pg of scope) {
    if (!pg.src.doc) continue;
    for (const k of await readBlocks(pg)) {
      const m = editMark(pg, k.id),
        was = m ? m.text : k.text,
        r = replaceIn(was, list);
      r.found.forEach((n, i) => (found[i] += n));
      r.changed.forEach((n, i) => (changed[i] += n));
      if (r.text !== was) await retype(pg, m || k, r.text);
    }
  }
  return { found, changed };
}
// a redaction's box reaches a little past the words' own, so no edge of a letter is left showing
async function jobRedact(list, scope) {
  const found = list.map(() => 0);
  for (const pg of scope) {
    if (!pg.src.doc) continue;
    let any = false;
    for (const [i, q] of list.entries()) {
      for (const rects of await hitsOn(pg, q.trim().toLowerCase())) {
        found[i]++;
        for (const [x, y, w, h] of rects) {
          const pad = Math.max(1, h * 0.1);
          pg.marks.push({ t: 'redact', x: x - pad, y: y - pad, w: w + 2 * pad, h: h + 2 * pad });
          any = true;
        }
      }
    }
    if (!pg.seen && !pg.canvas) dropText(pg);
    if (any) drawMarks(pg);
  }
  if (found.some((n) => n)) commit();
  return found;
}
// the form's fields by name: each widget's own way of keeping its value (values[key]), then every widget of it shows it
function jobFill(list, origin) {
  const byName = new Map();
  for (const pg of origin)
    for (const f of pg.fieldsInfo || []) {
      const a = f.a;
      if (!byName.has(a.fieldName)) byName.set(a.fieldName, []);
      byName.get(a.fieldName).push(f);
    }
  if (!byName.size) jobRefuse('This PDF has no form fields.');
  let done = 0;
  const missing = [];
  for (const it of list) {
    const name = String(it?.field ?? ''),
      widgets = byName.get(name);
    if (!widgets) {
      missing.push(name);
      continue;
    }
    const a = widgets[0].a,
      type = a.fieldType === 'Tx' ? 'text' : a.fieldType === 'Ch' ? 'choice' : a.radioButton ? 'radio' : 'checkbox';
    const got = fillValue(
      {
        name,
        type,
        readOnly: widgets.every((f) => f.a.readOnly),
        maxLen: a.maxLen || 0,
        on: a.exportValue || null,
        values: widgets.map((f) => f.a.buttonValue),
        options: (a.options || []).map((o) => ({ value: o.exportValue, label: o.displayValue || o.exportValue })),
      },
      it?.value
    );
    if (got.bad) jobRefuse(got.bad);
    const key = widgets[0].key;
    let now;
    if (type === 'radio') now = widgets.find((f) => f.value())?.a.buttonValue ?? null;
    else if (type === 'choice')
      now = key in values ? values[key] : (Array.isArray(a.fieldValue) ? a.fieldValue[0] : a.fieldValue) || '';
    else now = widgets[0].value();
    if (now === got.value) continue;
    values[key] = got.value;
    origin.forEach((p) =>
      p.fields.forEach((f) => {
        if (f.key === key) f.set(got.value);
      })
    );
    done++;
  }
  if (done) commit();
  return { done, missing };
}
// pictures added as pages, read and sized as a drop on the page view adds them, put after page `after` of the file
async function jobAddPages(add, origin) {
  const images = strings(add.images, 'addPages.images') || [];
  if (!images.length) jobRefuse('addPages needs at least one picture in images.');
  const after = add.after;
  if (after != null && !(Number.isInteger(after) && after >= 0 && after <= origin.length))
    jobRefuse(`addPages.after must be a page number from 0 to ${origin.length}.`);
  const added = await own.addSources(images);
  if (added.length !== images.length) throw new JobError('failed', 'A picture to add could not be read.');
  const out = [];
  for (const f of added) {
    if (f.kind !== 'image') jobRefuse(`${f.name} is not a JPG or PNG picture; only those can be added as pages.`);
    const got = await sourcePages(f);
    if (!got || got.bad) throw new JobError('damaged', f.name);
    fileSize += f.size;
    out.push(...got.out);
  }
  const at = insertAt(
    pages.map((p) => origin.indexOf(p) + 1 || null),
    after
  );
  pages.splice(at, 0, ...out);
  setList();
  out.forEach((p) => drawMarks(p));
  commit();
  return out.length;
}
async function jobEdit(job, kit) {
  const a = job.args || {},
    origin = pages.slice(),
    asked = (v) => (typeof v === 'string' ? (v.trim() ? pagesOf(v, origin.length) : undefined) : v);
  const name = String(a.name || '');
  if (!name) throw new JobError('failed', 'no file name to write');
  const done = {},
    notFound = [];
  let changed = false;

  // the shapes of what's asked, before anything changes
  const replace = a.replace == null ? null : Array.isArray(a.replace) ? a.replace : [a.replace];
  if (
    replace
    && !replace.every((r) => r && typeof r.find === 'string' && (r.with == null || typeof r.with === 'string'))
  )
    jobRefuse('replace must be a list of { find, with } texts.');
  if (replace && replace.some((r) => !r.find)) jobRefuse('A replace needs a text to find.');
  const redact = strings(a.redact, 'redact');
  if (redact && redact.some((q) => !q.trim())) jobRefuse('A redaction needs a text to find.');
  const fill = a.fill == null ? null : Array.isArray(a.fill) ? a.fill : [a.fill];
  if (fill && !fill.every((f) => f && typeof f.field === 'string'))
    jobRefuse('fill must be a list of { field, value }.');
  const size = a.compress == null ? null : compressKey(a.compress);
  if (a.compress != null && !size)
    jobRefuse('compress takes "small" (Balanced) or "least" (Compact), the two smaller file sizes Save As offers.');
  const reshape = a.keep != null || a.delete != null || a.rotate != null;
  // the file's permissions, as the window keeps to them: the page view's buttons, the edit and redaction tools, the form
  const may = (right, what) => rights[right] || jobRefuse(`This PDF's permissions don't allow ${what}.`);
  if (reshape || a.addPages != null) may('assemble', 'changing its pages');
  if (replace?.length) may('modify', 'changing its text');
  if (redact?.length) may('modify', 'redacting it');
  if (fill?.length) may('fill', 'filling in its form');

  // 1. pages kept, taken out and turned, as the page view does it (numbers are the file's as it was opened)
  if (reshape) {
    const want = {
      keep: asked(a.keep),
      delete: asked(a.delete),
      rotate: a.rotate && { ...a.rotate, pages: asked(a.rotate.pages) },
    };
    const edit = pageEdit(origin.length, want);
    if (edit.bad === 'no pages left') jobRefuse('No pages would be left; a PDF keeps at least one page.');
    if (edit.bad) jobRefuse('rotate.degrees must be 90, 180 or 270.');
    Object.assign(done, pageEditDone(origin.length, want, edit.pages));
    if (edit.pages.length !== origin.length || edit.pages.some((p) => p.turn)) {
      pages = edit.pages.map(({ n, turn }) => {
        const pg = origin[n - 1];
        pg.rot += turn;
        return pg;
      });
      nowAt = clamp(nowAt, 0, pages.length - 1);
      setList();
      commit();
      changed = true;
    }
  }
  // the pages the words' changes reach: those the job named, among the pages left
  const scope = kit
    .pages(origin.length)
    .map((n) => origin[n - 1])
    .filter((pg) => pages.includes(pg));

  // 2. words replaced in their paragraphs
  if (replace?.length) {
    const r = await jobReplace(replace, scope);
    done.replace = r.changed.reduce((s, n) => s + n, 0);
    replace.forEach((x, i) => r.found[i] || notFound.push(x.find));
    if (done.replace) changed = true;
  }
  // 3. words blacked out for good
  if (redact?.length) {
    const found = await jobRedact(redact, scope);
    done.redact = found.reduce((s, n) => s + n, 0);
    redact.forEach((q, i) => found[i] || notFound.push(q));
    if (done.redact) changed = true;
  }
  // 4. the form filled in
  if (fill?.length) {
    const r = jobFill(fill, origin);
    done.fill = r.done;
    notFound.push(...r.missing);
    if (r.done) changed = true;
  }
  // 5. pictures added as pages
  if (a.addPages != null) {
    done.addPages = await jobAddPages(a.addPages, origin);
    changed = true;
  }
  // 6. the pictures in the file made smaller as it's written
  if (size) {
    sizeKey = size;
    done.compress = 1;
    changed = true;
  }
  if (!changed) return { saved: false, done: {}, notFound };

  const r = await saveTo(kit.path(name), 'pdf');
  if (r.status === 'failed' && r.kind === 'unreadable') throw new JobError('damaged', '');
  if (r.status !== 'saved') throw new JobError('failed', r.kind || r.status || '');
  return { saved: true, done, notFound };
}

function afterSave(r) {
  if (r.exported) return;
  savedSnap = history[hAt];
  fileName = r.name;
  fileSize = r.size || fileSize;
  syncCount();
}

// ---------- opening ----------
const pdfDate = (d) => {
  const m = /^D:(\d{4})(\d{2})(\d{2})/.exec(d || '');
  return m ? `${m[1]}-${m[2]}-${m[3]}` : '';
};
// a file with a password asks for it; a wrong one asks again; giving up leaves the window as it was
async function loadPdf(data, name, known = null) {
  let pw = known,
    wrong = false;
  for (;;) {
    const task = pdfjs.getDocument({
      data: data.slice(),
      password: pw || undefined,
      isEvalSupported: false,
      enableXfa: false,
      verbosity: 0,
      cMapUrl: new URL('./cmaps/', import.meta.url).href,
      cMapPacked: true,
      standardFontDataUrl: new URL('./standard_fonts/', import.meta.url).href,
      useSystemFonts: false,
      disableFontFace: false,
    });
    try {
      const doc = await task.promise;
      return { doc, password: pw };
    } catch (e) {
      task.destroy();
      if (e && e.name === 'PasswordException') {
        // a job asks nobody: it tries the password it was given, once
        if (jobNow) {
          const given = jobNow.args?.password;
          if (pw == null && given) {
            pw = String(given);
            continue;
          }
          throw new JobError('password', pw == null ? 'the file needs a password' : 'wrong password');
        }
        wrong = pw != null;
        pw = await askPassword(name, wrong);
        if (pw == null) return null;
        continue;
      }
      throw e;
    }
  }
}
async function openPdf(path) {
  let bytes;
  try {
    bytes = new Uint8Array(await own.readPdf(path));
  } catch (e) {
    return { status: String(e) === 'missing' || String(e) === 'refused' ? String(e) : 'damaged' };
  }
  const name = path.replace(/^.*[\\/]/, '');
  let got;
  try {
    got = await loadPdf(bytes, name);
  } catch (e) {
    return { status: e instanceof JobError ? e.why : 'damaged' };
  }
  if (!got) {
    setTimeout(() => shell.setState(''), 0);
    return { status: 'abandoned' };
  }
  // a locked file's page numbers can only come off once its password is known
  const bare = got.password && (await own.readUnnumbered(got.password));
  if (bare) {
    got.doc.destroy();
    try {
      got = await loadPdf(new Uint8Array(bare), name, got.password);
    } catch {
      return { status: 'damaged' };
    }
    if (!got) return { status: 'abandoned' };
  }
  const doc = got.doc,
    out = [];
  try {
    // asked for many at a time: one after another, a file of thousands of pages would wait on as many round trips
    const size = async (n) => {
      const v = (await doc.getPage(n)).getViewport({ scale: 1 });
      return { n, w: v.width, h: v.height, vt: v.transform };
    };
    for (let n = 1; n <= doc.numPages; n += 64)
      out.push(
        ...(await Promise.all(Array.from({ length: Math.min(64, doc.numPages - n + 1) }, (_, i) => size(n + i))))
      );
  } catch {
    return { status: 'damaged' };
  }
  if (!out.length) return { status: 'damaged' };
  const r = await own.adoptPdf(path, got.password);
  pending = { doc, sizes: out, r, password: got.password };
  return r;
}
async function hold(p) {
  closeAll();
  setTool('');
  if (pagesMode) {
    pagesMode = false;
    root.classList.remove('pages-mode');
    pagesBtn.setAttribute('aria-pressed', 'false');
  }
  restartPump();
  forgetPages();
  for (const d of docs.values()) if (d !== p.doc) d.destroy();
  docs = new Map([[0, p.doc]]);
  rasterCache = new Map();
  pictureCache = null;
  own.dropStash();
  values = {};
  picked = null;
  capture = null;
  forgetFound();
  pickedPages = new Set();
  password = p.password;
  void password;
  rights = { ...ALL, ...(p.r.rights || {}) };
  lockFrom(rights, p.password);
  pages = p.sizes.map((s) => makePage({ doc: p.doc, n: s.n, sid: 0 }, s.w, s.h, s.vt));
  fileName = p.r.name;
  fileSize = p.r.size;
  numbers = numbersWas = keptNumbers(p.r.numbers);
  numbersDrawn = !!numbers;
  burned = '';
  opened = true;
  const m = await p.doc.getMetadata().catch(() => ({ info: {} })),
    info = m.info || {};
  meta_ = {
    title: info.Title,
    author: info.Author,
    subject: info.Subject,
    producer: info.Producer,
    created: pdfDate(info.CreationDate),
    version: info.PDFFormatVersion,
  };
  outline = await readOutline(p.doc).catch(() => []);
  outlineWas = outlineKey(outline);
  bmPicked = new Set();
  bmAnchor = null;
  bmShut = shutFrom(outline);
  bmHeld = new Set();
  syncCount();
  zoom = fitZ();
  fitted = true;
  setList();
  pages.forEach(drawMarks);
  const back = +(store.get(posKey()) || 0);
  nowAt = clamp(back, 0, pages.length - 1);
  // the file opens with its bookmarks folded as it lists them; the page it opens at doesn't unfold them
  bmSeenAt = nowAt;
  cancelAnimationFrame(scrollRaf);
  gliding = false;
  stage.scrollTop = nowAt ? pages[nowAt].el.offsetTop - topGap() : 0;
  heldTop = stage.scrollTop;
  heldY = 0;
  stage.scrollLeft = 0;
  history = [snap()];
  hAt = 0;
  savedSnap = history[0];
  syncHist();
  syncPageNo();
  syncPct();
  drawToc();
  syncPicked();
  syncRights();
  shell.changed();
  navPrev.hidden = navNext.hidden = false;
  root.classList.add('has-doc');
  if (!reduce) list.animate([{ opacity: 0 }, { opacity: 1 }], MOVE);
}
function goEmpty() {
  closeAll();
  setTool('');
  if (pagesMode) {
    pagesMode = false;
    root.classList.remove('pages-mode');
    pagesBtn.setAttribute('aria-pressed', 'false');
  }
  restartPump();
  forgetPages();
  for (const d of docs.values()) d.destroy();
  root.classList.remove('has-doc');
  docs = new Map();
  pages = [];
  list.replaceChildren();
  opened = false;
  fileName = '';
  numbers = numbersWas = null;
  outline = [];
  outlineWas = '';
  bmPicked = new Set();
  bmShut = new Set();
  bmHeld = new Set();
  bmSeenAt = -1;
  rights = ALL;
  lockFrom(ALL, '');
  values = {};
  hideRights();
  history = [];
  hAt = 0;
  savedSnap = null;
  rasterCache = new Map();
  pictureCache = null;
}

// ---------- the password: the family's question box, with Text's underline field and its caret ----------
const pwWrap = el('div', 'ask-wrap pw-wrap');
pwWrap.setAttribute('role', 'alertdialog');
pwWrap.setAttribute('aria-modal', 'true');
pwWrap.id = 'passwordAsk';
const pwBox = el('div', 'ask'),
  pwTitle = el('p', 'ask-title dyn'),
  pwNote = el('p', 'pw-note dyn'),
  pwField = el('span', 'fi pw-in'),
  pwIn = document.createElement('input');
pwIn.type = 'password';
pwIn.id = 'passwordText';
pwIn.autocomplete = 'off';
pwIn.spellcheck = false;
pwField.appendChild(pwIn);
const pwRow = el('div', 'ask-row'),
  pwCancel = el('button', 'btn soft', '取消'),
  pwOk = el('button', 'btn primary', '解锁');
pwCancel.type = pwOk.type = 'button';
pwCancel.id = 'passwordCancel';
pwOk.id = 'passwordOpen';
pwRow.append(el('i', 'ask-gap'), pwCancel, pwOk);
pwBox.append(pwTitle, pwField, pwNote, pwRow);
pwWrap.appendChild(pwBox);
shell.translates(pwWrap);
let pwAnswer = null,
  pwKind = 'open';
// the box asks for the password that opens the file, or ('permissions') the one that lifts its limits
function pwWords() {
  pwTitle.textContent = T(pwKind === 'permissions' ? '输入权限密码' : '此 PDF 受密码保护');
  pwIn.placeholder = T(pwKind === 'permissions' ? '权限密码' : '密码');
}
function askPassword(name, wrong, kind = 'open') {
  return new Promise((ok) => {
    pwAnswer = ok;
    pwKind = kind;
    pwWords();
    pwNote.textContent = wrong ? T('密码不正确，请重新输入。') : '';
    pwNote.classList.toggle('bad', wrong);
    // in the page only while it asks, so it is never mistaken for the family's own question box
    pwIn.value = '';
    document.body.appendChild(pwWrap);
    void pwWrap.offsetWidth;
    pwWrap.classList.add('on');
    setTimeout(() => pwIn.focus(), 30);
  });
}
const pwDone = (v) => {
  pwWrap.classList.remove('on');
  setTimeout(() => {
    if (!pwWrap.classList.contains('on')) pwWrap.remove();
  }, 300);
  const f = pwAnswer;
  pwAnswer = null;
  if (f) f(v);
};
pwCancel.addEventListener('click', () => {
  sound();
  pwDone(null);
});
pwOk.addEventListener('click', () => {
  sound();
  pwDone(pwIn.value);
});
pwIn.addEventListener('keydown', (e) => {
  e.stopPropagation();
  if (e.key === 'Enter') {
    e.preventDefault();
    sound();
    pwDone(pwIn.value);
  } else if (e.key === 'Escape') {
    sound();
    pwDone(null);
  }
});
pwWrap.addEventListener('keydown', (e) => e.stopPropagation());

// ---------- a file that limits what can be done: the family's notice row ----------
const limits = shell.notice('该文档设有权限保护；部分编辑与导出功能不可用。', [['知道了', null]], {
  icon: 'info',
  id: 'limitNotice',
});
const showRights = () => limits.show(),
  hideRights = () => limits.hide();
function syncRights() {
  toolBtns.forEach((b) => {
    b.disabled = !allowed(b.dataset.k);
  });
  pages.forEach((p) => (p.fieldsInfo || []).forEach((f) => f.sync()));
  ['docx', 'png', 'jpg'].forEach((k) => {
    const b = document.getElementById('fmt-' + k);
    if (b) b.hidden = !rights.copy;
  });
  syncPicked();
  const add = document.getElementById('tocAdd');
  if (add) add.disabled = !canBook();
  const limited = !rights.modify || !rights.copy || !rights.annotate || !rights.fill || !rights.assemble;
  if (limited) showRights();
  else hideRights();
}

// ---------- keys ----------
function keyDown(e) {
  const mod = modKey(e),
    k = e.key,
    typing = /INPUT|TEXTAREA/.test(document.activeElement.tagName) && document.activeElement.type !== 'range';
  // the browser's own find, print and reload are the family's to stop; here they do nothing either
  if (k === 'F5' || (mod && ['p', 'r'].includes(k.toLowerCase()))) return;
  if (!opened) {
    if (mod && k.toLowerCase() === 'f') e.preventDefault();
    return;
  }
  if (mod && k.toLowerCase() === 'f') {
    e.preventDefault();
    openFind();
    return;
  }
  if (k === 'Escape') {
    if (picking) {
      stopPicking();
      return;
    }
    if (editing) {
      finishEdit();
      return;
    }
    if (capture) {
      clearCapture();
      return;
    }
    if (closeSheets()) return;
    if (selBar.classList.contains('on')) {
      hideSelBar();
      return;
    }
    // the contents open beside the tools: Esc puts the tool down first
    if (tool && tocOn() && !findBox.classList.contains('on') && !document.querySelector('.set.on, .pop.on, .dlg.on')) {
      setTool('');
      return;
    }
    if (closeAll()) return;
    if (tool) {
      setTool('');
      return;
    }
    if (pagesMode) leavePages();
    return;
  }
  if (typing) return;
  if (mod && k.toLowerCase() === 'z') {
    e.preventDefault();
    if (e.shiftKey) redo();
    else undo();
    return;
  }
  if (mod && k.toLowerCase() === 'y' && yRedoes) {
    e.preventDefault();
    redo();
    return;
  }
  if (mod && k.toLowerCase() === 'a' && pagesMode) {
    e.preventDefault();
    pickedPages = new Set(pages);
    syncPicked();
    return;
  }
  if (mod && (k === '=' || k === '+')) {
    e.preventDefault();
    zoomBy(1.25);
    return;
  }
  if (mod && k === '-') {
    e.preventDefault();
    zoomBy(1 / 1.25);
    return;
  }
  if (mod && k === '0') {
    e.preventDefault();
    fitNow();
    return;
  }
  if (mod && k.toLowerCase() === 'c' && !rights.copy) {
    e.preventDefault();
    return;
  }
  if (k === 'Delete' || k === 'Backspace') {
    if (picked) {
      removePicked();
      return;
    }
    if (pagesMode) {
      deletePicked();
      return;
    }
  }
  if (pagesMode) return;
  // the Mac's ⌘↑ ⌘↓: the first and the last page, as Home and End (fn ← →) and Preview
  const edge = macEdge(e);
  if (edge) {
    e.preventDefault();
    goPage(edge === 'end' ? pages.length - 1 : 0);
  } else if (k === ' ' && !document.querySelector('.set.on, .pop.on, .dlg.on, .ask-wrap.on')) {
    e.preventDefault();
    spaceStep(e.shiftKey ? -1 : 1);
  } else if (k === 'PageDown') {
    e.preventDefault();
    // these keys turn pages quickly: at once, with nothing sliding past
    turnPage(1, true);
  } else if (k === 'PageUp') {
    e.preventDefault();
    turnPage(-1, true);
  } else if (k === 'Home') {
    e.preventDefault();
    goPage(0);
  } else if (k === 'End') {
    e.preventDefault();
    goPage(pages.length - 1);
  }
}

// ---------- settings: one row of its own, on the family's General page ----------
shell.settingRow('general', {
  id: 'dimPaper',
  title: '页面随深色模式变暗',
  get: () => dimPaper,
  set: (on) => {
    dimPaper = on;
    store.set('dotany-pdf-dim', dimPaper ? 'on' : null);
    repaintPaper();
  },
});
shell.settingRow('general', {
  id: 'tocPush',
  title: '打开目录时页面右移',
  get: () => tocPushes,
  set: (on) => {
    tocPushes = on;
    store.set('dotany-pdf-toc-push', on ? null : 'off');
    syncPads();
  },
});
function repaintPaper() {
  root.classList.toggle('dim-paper', nightDim());
  pages.forEach((p) => {
    p.canvasKey = '';
  });
  thumbed.forEach(standIn);
  pump();
}
new MutationObserver(repaintPaper).observe(root, { attributes: true, attributeFilter: ['data-theme', 'data-scheme'] });
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', repaintPaper);

// ---------- the language: what's drawn here is drawn again ----------
shell.onLang(() => {
  findIn.placeholder = T('查找');
  // the add tile sits among the pages, not in a part that translates itself
  addBlank.querySelector('span').textContent = T('插入空白页');
  addFile.textContent = T('从文件导入页面');
  if (opened) {
    syncCount();
    drawToc();
    syncPicked();
    renderPanel();
  }
  if (pwWrap.classList.contains('on')) pwWords();
  requestAnimationFrame(syncSeg);
});

// ---------- begin ----------
placeTools();
repaintPaper();
if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => syncSeg());
// with DOTANY_TEST set, shell.test exposes the open document and its actions, so that an automated test can read and drive it
// getters stay getters: what a test reads is always what is open now
Object.defineProperties(
  shell.test,
  Object.getOwnPropertyDescriptors({
    get pages() {
      return pages;
    },
    get now() {
      return nowAt;
    },
    get zoom() {
      return zoom;
    },
    get mode() {
      return pagesMode;
    },
    get picked() {
      return pickedPages;
    },
    get hits() {
      return [...foundEarly, ...foundLate].flatMap((f) => f.at.map(() => ({ pg: f.pg })));
    },
    get at() {
      return hitAt ? hitIndex(hitAt) : -1;
    },
    get finding() {
      return finding;
    },
    get values() {
      return values;
    },
    get tool() {
      return tool;
    },
    get layout() {
      return layout;
    },
    setLayout,
    get rights() {
      return rights;
    },
    get opened() {
      return opened;
    },
    goPage,
    setTool,
    enterPages,
    leavePages,
    readBlocks,
    blockLines,
    commit,
    drawMarks,
    openBlock,
    finishBlock,
    markFor,
    editMark,
    addPaths,
    pick: (ns) => {
      pickedPages = new Set(ns.map((n) => pages[n]));
      syncPicked();
    },
    rotatePicked,
    deletePicked,
    openExtract,
    async plan() {
      return planOf(pages);
    },
    // a change, as a person's highlight would make one
    touch() {
      const pg = pages[0];
      pg.marks.push({ t: 'hl', color: 'green', rects: [[pg.w * 0.1, pg.h * 0.1, pg.w * 0.2, 12]] });
      drawMarks(pg);
      commit();
    },
    memory: () => own.memory(),
    get history() {
      return hAt;
    },
  })
);
shell.begin();
