// DotAny Sheets: the family's window around a table. The table itself — hairlines across, one frame that glides from
// cell to cell, the dock with the cell's contents or the selection's sum, filter and sort that only change what you see,
// find and replace, the sheets as a sliding capsule beside the file's name — is drawn and edited here. Everything around
// it, from the top bar to settings and save as, is shared/web. Reading and writing files is xlsx.js, sheet.js and the
// Rust side.
import { createShell } from '@dotany/web/shell.js';
import { el, root, reduce, sound, icon, EASE } from '@dotany/web/shared.js';
import { T, lang, num, size as sizeText } from '@dotany/web/i18n.js';
import { system } from './numfmt.js';
import { inkfall } from '@dotany/web/inkfall-input.js';
import { openWithPassword, passwordFor } from '@dotany/web/password.js';
import { LUCIDE } from './icons.js';
import * as own from './backend.js';
import {
  sniffDelimiter,
  parseDelimited,
  lineEndOf,
  writeDelimited,
  parseClipboard,
  colName,
  formatNumber,
  plainNumber,
  looksNumber,
  evaluate,
  parse,
  NotSupported,
  FormulaError,
  moveRefs,
  tidyFormula,
  typedFormula,
  epoch,
} from './sheet.js';
import { readXlsx, patchXlsx, freshXlsx } from './xlsx.js';
import { editPlan, blockOf, moveRows, boundFormula, sharedFormula, sameValue } from './edit.js';
import { createEditor, typingClass } from './editor.js';
import { withStyle, styleIdAt } from './style.js';
import { touch, shiftLayers, snapLayers, restoreLayers } from './layers.js';
import { JobError } from '@dotany/web/job.js';
import { modKey, yRedoes, os } from '@dotany/web/keys.js';
import { printWindow, invoke } from '@dotany/web/backend.js';
import { openLink } from '@dotany/web/link-ask.js';
import { createGrid, adoptLayers } from './grid/draw.js';
import { parseRef } from './grid/chart.js';
import { pageZoom } from '@dotany/web/page-zoom.js';
import { initFiles, FAKE, BIG } from './files.js';
import { ask } from './ask.js';
import { hooks } from './hooks.js';
import { initPanels } from './panels/index.js';
// the format bar under the top bar, its menus, hidden and grouped rows and columns, row heights, print settings
import * as fmt from './fmtbar.js';
// right-click menus, the clipboard, rows and cells put in and taken out, fill series, several blocks, F4 (handling.js)
import { createHandling } from './handling.js';

// the tool's own words in other languages: src/lang/<code>.json, added to the family's (shared/web/lang) by createShell
import en from './lang/en.json';

// Ctrl and the wheel, Ctrl+= and Ctrl+-: the whole window larger or smaller, kept for the next one
pageZoom();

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
  xlsx: { ext: '.xlsx', label: 'XLSX' },
  csv: { ext: '.csv', label: 'CSV' },
  tsv: { ext: '.tsv', label: 'TSV' },
};
const BOOKISH = ['xlsx', 'xlsm', 'xls', 'ods', 'xlsb', 'fods', 'dbf', 'sqlite', 'html', 'xml2003', 'new'];
// read on the Rust side into cells (dotany-table), and only ever viewed
// (a web page of tables or an Excel 2003 XML file named .xls are read so too, and can be edited: saved as XLSX)
const MODELLED = ['xls', 'ods', 'xlsb', 'fods', 'dbf', 'sqlite', 'html', 'xml2003'];
const FORMAT_NAMES = { new: 'XLSX', sqlite: 'SQLite' };

const shell = createShell({
  name: 'DotAny Sheets',
  icons: LUCIDE,
  words: WORDS,
  notices: () => import('./notices.generated.js'),
  dropTitle: '拖拽表格至此',
  fileKind: '电子表格',
  soundNote: '触发按钮操作时播放提示音。',
  licences: [
    ['fflate', 'XLSX', 'MIT'],
    ['calamine', 'XLS、ODS', 'MIT'],
    ['SQLite', 'SQLite', 'Public Domain'],
    ['chardetng', '字符编码', 'MIT / Apache-2.0'],
    ['RustCrypto', '文件加密', 'MIT / Apache-2.0'],
  ],
  formats: FORMATS,
  formatOf: () => (!cardOnXlsx && !readOnly && (kind === 'csv' || kind === 'tsv') ? kind : 'xlsx'),
  cantOpen: { damaged: '文件已损坏，或并非有效的电子表格。', locked: '此表格的加密方式暂不支持。' },
  failWords: {
    encoding: '表格中包含当前字符编码无法表示的文字，未能保存。请尝试切换为 UTF-8，当前编辑仍完整保留在此窗口中。',
  },
  open: openPath,
  show(r) {
    if (pending && pending.path === (r.path || NEW)) holdPending(r);
  },
  clear: closeBook,
  dirty: () => opened && hAt !== savedAt,
  discard() {
    savedAt = hAt;
    files.closed(true);
  },
  // 和另一个版本对比… (compare.js)
  fileItems: () => files.menuItems(),
  estimate,
  save: saveTo,
  saved: afterSave,
  saveRows,
  // an XLSX can carry a password: kept, changed or taken off with the card's lock; a CSV or TSV can't
  passwordFor: (fmt) => (fmt === 'xlsx' ? pass : null),
  saveNote,
  keys,
  // from one side panel to another the glass stays and eases to the new height
  sideMorph: true,
  // Print… opens the print settings panel; its button prints (printSheet)
  print: () => fmt.openPrint(),
  // Save {Mod+S} writes the workbook over itself in its own format (Save As is {Mod+Shift+S}); a file only read goes to
  // Save As
  saveInPlace: {
    // the whole workbook, never only the rows a filter shows (that is Save As's copy)
    save: async () => {
      files.beforeSave();
      // a table opened only in part (its first million rows) never goes over its whole file
      if (readOnly || book.some((s) => s.cut)) return shell.openSaveAs();
      // a CSV or TSV keeps values only: if the table has looks it would lose, say so first (as Excel does)
      if ((kind === 'csv' || kind === 'tsv') && !plainKept && looksLost()) {
        const fmtName = kind.toUpperCase();
        const a = await ask({
          title: T('{fmt} 格式仅保存文本与数值', { fmt: fmtName }),
          html: esc(
            T('格式、合并单元格、批注、图片与图表不会存入 {fmt} 文件；如需保留，请另存为 XLSX。', {
              fmt: fmtName,
            })
          ),
          no: T('仍存为 {fmt}', { fmt: fmtName }),
          yes: T('另存为 XLSX'),
        });
        if (a === 'yes') {
          cardOnXlsx = true;
          try {
            shell.openSaveAs();
          } finally {
            cardOnXlsx = false;
          }
          return false;
        }
        if (a !== 'no') return false;
        plainKept = true;
      }
      // the card's own choices as the file has them: its encoding, and its password
      resetCard();
      // a web page or XML file named .xls becomes an XLSX: Save As, unless it is already named .xlsx
      return shell.saveHere(FAKE.includes(kind) ? 'xlsx' : kind);
    },
    auto: () => false,
    whileDirty: true,
  },
  newFile: { label: '新建表格', run: (fmt) => makeBook(fmt) },
  beforeGuard: () => {
    files.beforeSave();
    commitTyping();
  },
  beforeSaveAs: () => {
    files.beforeSave();
    commitTyping();
  },
  // the `dotany` command's jobs (@dotany/web/job.js): the window never shows and nothing asks anything. A save takes
  // what the save card would have chosen from the job's options; an edit is the window's own edits, then its save
  job: {
    before(job) {
      jobNow = job;
    },
    // the Rust side has made the file the open one (sheet_opened): a save over an XLSX copies from it
    opened: () => openedNow,
    prepare: (job) => jobPrepare(job),
    edit: (job, kit) => editJob(job, kit),
  },
});
const { stage: shellStage, head, metaEl } = shell;

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const MOVE = { duration: 240, easing: EASE };
const money = (b) => sizeText(b, { zero: true, gb: true });
const plain = (n) =>
  Math.abs(n) >= 1000 ? n.toLocaleString('en-US', { maximumFractionDigits: 2 }) : String(+n.toFixed(2));

// ---------- what's open ----------
const RH = 30,
  LH = 28,
  NO = 60,
  MINW = 40,
  DEFW = 104;
// `kind` is what the file in the window is now; `origin` what it was opened as, which is what every save starts from
let opened = false,
  fileSize = 0,
  kind = 'xlsx',
  origin = 'xlsx',
  readOnly = false,
  csvInfo = null,
  extras = null,
  pkg = null,
  names = {},
  nameList = [],
  book = [],
  at = 0,
  pending = null,
  // a text table too large to change, opened only for looking (files.js bigAsk)
  bigView = false,
  // the workbook while a comparison is shown in its place (aside)
  asideOf = null,
  // Save over a CSV or TSV that has looks it can't keep: asked once per file opened; true after 仍存为 CSV
  plainKept = false,
  // the save card opens on XLSX once (the CSV question's 另存为 XLSX)
  cardOnXlsx = false,
  // what files.js does around the file (initFiles, once the window's parts are made)
  files = null;
const sheet = () => book[at];
const esc = (t) =>
  String(t ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);
// what a CSV or TSV can't hold: cells' looks, merges, notes, links, rules, list choices, pictures and charts
function looksLost() {
  const some = (x) => !!x && (x instanceof Map ? x.size > 0 : Object.values(x).some((v) => v));
  const styled = (rows) => Array.isArray(rows) && rows.some((row) => (Array.isArray(row) ? row.some((v) => v) : !!row));
  return book.some(
    (s) =>
      styled(s.sty)
      || some(s.rowSty)
      || some(s.colSty)
      || (s.merges || []).length > 0
      || some(s.notes)
      || some(s.links)
      || (s.cf || []).length > 0
      || (s.dv || []).length > 0
      || (s.objs || []).length > 0
  );
}
const isBook = () => BOOKISH.includes(kind);
const makeSheet = (name, rows, widths = {}, x = null, raw = null) => {
  const s = {
    name,
    rows,
    widths,
    x,
    raw,
    headerOn: false,
    sort: null,
    filters: {},
    view: null,
    sel: { r: 0, c: 0, r2: 0, c2: 0 },
  };
  s.headerOn = looksHeader(rows);
  return s;
};
function looksHeader(rows) {
  const a = rows[0],
    b = rows[1];
  if (!a || !b || a.length < 2) return false;
  const words = a.filter((x) => typeof x === 'string' && x && !looksNumber(x)).length;
  const others = (b || []).filter((x) => typeof x !== 'string' || looksNumber(x) || /\d/.test(x)).length;
  return words >= a.filter((x) => x !== '' && x != null).length && (others > 0 || rows.length > 2);
}
const colCount = (s) =>
  Math.max(
    s.rows.reduce((m, r) => Math.max(m, r ? r.length : 0), 0),
    0
  );
// the columns drawn: the used ones and a few more, at least far enough for every picture, shape and chart, and across
// the window however wide it is
let across = { s: null, n: 0 };
const objCols = (s) =>
  (s.objs || []).reduce(
    (n, o) => Math.max(n, (o.to ? o.to.c : (o.from ? o.from.c : 0) + Math.ceil((o.w || 0) / DEFW)) + 2),
    0
  );
const shownCols = (s) => Math.max(colCount(s) + 4, 12, objCols(s), across.s === s ? across.n : 0);

// ---------- values ----------
let cache = new Map();
function cellRaw(s, r, c) {
  const row = s.rows[r];
  return row ? row[c] : undefined;
}
const sheetNamed = (name) => {
  const n = String(name).toLowerCase();
  return book.find((b) => b.name.toLowerCase() === n);
};
const treeCache = new Map();
const treeOf = (f) => {
  let t = treeCache.get(f);
  if (t === undefined) {
    try {
      t = parse(f);
    } catch (e) {
      t = e;
    }
    if (treeCache.size > 20000) treeCache.clear();
    treeCache.set(f, t);
  }
  if (t instanceof Error) throw t;
  return t;
};
function valueOf(s, r, c, stack = new Set()) {
  const x = cellRaw(s, r, c);
  if (x == null || x === '') return '';
  if (typeof x === 'string') return looksNumber(x) ? +x : x;
  if (x.f == null) return x.n;
  const key = s.name + '!' + r + ':' + c;
  if (cache.has(key)) {
    const v = cache.get(key);
    if (v instanceof Error) throw v;
    return v;
  }
  if (stack.has(key)) throw new FormulaError('#REF!');
  stack.add(key);
  try {
    const read = (name, rr, cc) => {
      const target = name ? sheetNamed(name) : s;
      if (!target) throw new FormulaError('#REF!');
      return valueOf(target, rr, cc, stack);
    };
    const v = evaluate(treeOf(x.f), {
      read,
      name: (n) => names[n.toUpperCase()] || null,
      blank: (name, rr, cc) => {
        const y = cellRaw(name ? sheetNamed(name) : s, rr, cc);
        return y == null || y === '';
      },
    });
    cache.set(key, v);
    return v;
  } catch (e) {
    // a formula this code can't work out keeps the result the file came with
    if (e instanceof NotSupported && x.c != null && x.c !== '') {
      const v = typeof x.c === 'object' ? x.c.n : x.c;
      cache.set(key, v);
      return v;
    }
    const err = e instanceof NotSupported || e instanceof FormulaError ? e : new FormulaError();
    cache.set(key, err);
    throw err;
  } finally {
    stack.delete(key);
  }
}
const BAD = '\u0000bad';
function textOf(s, r, c) {
  const x = cellRaw(s, r, c);
  if (x == null || x === '') return '';
  if (typeof x === 'string') return x;
  if (x.f == null) return formatNumber(x.n, x.fmt);
  try {
    const v = valueOf(s, r, c);
    return typeof v === 'number' ? formatNumber(v, x.fmt) : typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : String(v);
  } catch {
    return BAD;
  }
}
const shownText = (t) => (t === BAD ? T('#错误') : t);
// what a file gets: the shown text, with an error as spreadsheets name it
function fileText(s, r, c) {
  const t = textOf(s, r, c);
  if (t !== BAD) return t;
  try {
    valueOf(s, r, c);
  } catch (e) {
    return e instanceof FormulaError ? e.code : '#VALUE!';
  }
  return '';
}
const sourceOf = (x) =>
  x == null || x === ''
    ? ''
    : typeof x === 'string'
      ? x
      : x.f != null
        ? x.f
        : x.fmt === '%'
          ? plainNumber(x.n * 100) + '%'
          : formatNumber(x.n, x.fmt === ',' ? '' : x.fmt);
// what someone typed: a formula, a number in a numbered cell of a workbook, or the words exactly as typed. `typed` is
// set for what was typed into a cell or the bar, where an input method may have made a formula's marks full-width
const fromTyped = (t, old, typed) => {
  if (typed) t = typedFormula(t);
  const fmt = old && typeof old === 'object' ? old.fmt || '' : '';
  if (t.startsWith('=') && t.length > 1) return { f: tidyFormula(t), fmt };
  if (isBook() && fmt && looksNumber(t)) return { n: +t, fmt };
  return t;
};

// ---------- the view: filtering and sorting only change what you see, never the file ----------
function dataRows(s) {
  if (s.view) return s.view;
  const first = frozenRows(s),
    active = Object.keys(s.filters).length > 0;
  let out = [];
  for (let r = first; r < s.rows.length; r++) {
    if (active) {
      let keep = true;
      for (const c in s.filters)
        if (!s.filters[c].has(shownText(textOf(s, r, +c)))) {
          keep = false;
          break;
        }
      if (!keep) continue;
    }
    out.push(r);
  }
  if (s.sort) {
    const { c, up } = s.sort,
      val = (r) => {
        try {
          return valueOf(s, r, c);
        } catch {
          return '';
        }
      };
    const keyed = out.map((r) => [val(r), r]);
    keyed.sort((a, b) => {
      const x = a[0],
        y = b[0];
      if (x === '' && y !== '') return 1;
      if (y === '' && x !== '') return -1;
      const d =
        typeof x === 'number' && typeof y === 'number'
          ? x - y
          : String(x).localeCompare(String(y), 'zh-CN', { numeric: true });
      return (up ? d : -d) || a[1] - b[1];
    });
    out = keyed.map((k) => k[1]);
  }
  s.view = out;
  return out;
}
const hasView = (s = sheet()) => !!s && (!!s.sort || Object.keys(s.filters).length > 0);
const blanks = (s) => (hasView(s) ? 0 : Math.max(40, 60 - s.rows.length));
// the rows that stay at the top: the file's frozen rows, else the header row of a table that has one
const frozenRows = (s) => (s.freeze && s.freeze.r ? s.freeze.r : s.headerOn ? 1 : 0);
const hdr = () => frozenRows(sheet());
// a table typed or pasted into a new sheet has no header row while it is empty: it is looked for again before rows are
// sorted, filtered or taken out, so that the header never goes among them
function findHeader(s = sheet()) {
  if (s.headerOn || (s.freeze && s.freeze.r) || !looksHeader(s.rows)) return;
  s.headerOn = true;
  s.view = null;
  grid.invalidate();
  layout();
}
const displayCount = () => {
  const s = sheet();
  return hdr() + dataRows(s).length + blanks(s);
};
// ---------- printing: the sheet in view as a table on paper, in the order it is shown, as wide as its columns ----------
const paper = el('div', 'print-sheet');
document.body.appendChild(paper);
function printSheet() {
  if (!opened) return;
  commitTyping();
  const s = sheet(),
    cols = colCount(s),
    top = frozenRows(s),
    rows = [...Array.from({ length: top }, (_, i) => i), ...dataRows(s)];
  // the last row and column with anything in them
  let lastRow = -1,
    lastCol = -1;
  rows.forEach((r, i) => {
    for (let c = cols - 1; c > lastCol; c--)
      if (textOf(s, r, c) !== '') {
        lastCol = c;
        lastRow = i;
        break;
      }
    if (i > lastRow && (s.rows[r] || []).some((x) => x != null && x !== '')) lastRow = i;
  });
  // the cells with their look, merged cells merged, hidden rows and columns left out (grid/draw.js)
  const table = grid.printTable(rows.slice(0, lastRow + 1), lastCol, top);
  paper.replaceChildren(table);
  // the sheet's print settings: margins, title rows on every page, fit to one page (fmtbar.js)
  fmt.printLayout(paper, table, rows.slice(0, lastRow + 1));
  printWindow();
}
// display row → row in the file
function fileRow(d) {
  const s = sheet(),
    top = frozenRows(s);
  if (d < top) return d;
  const i = d - top,
    list = dataRows(s);
  return i < list.length ? list[i] : Math.max(s.rows.length, hdr()) + (i - list.length);
}
const yOf = (d) => grid.yOf(d);
// a column's width: its own, else the sheet's default from the file (defW), else the family's
const widthOf = (c) => {
  const s = sheet(),
    w = s.widths[c];
  return w != null ? clamp(w, MINW, 560) : s.defW ? clamp(s.defW, MINW, 560) : DEFW;
};
// where each column starts (hidden ones take no room), worked out with the rows' places by grid/draw.js
let colXs = [];
function measureCols() {
  colXs = grid.measure();
}

// ---------- the window: the table in the family's stage ----------
const stage = el('main', 'sh-stage'),
  gridEl = el('div', 'sh-grid'),
  headEl = el('div', 'sh-head'),
  lettersEl = el('div', 'sh-letters'),
  frozenEl = el('div', 'sh-frows'),
  bodyEl = el('div', 'sh-body'),
  rowsEl = el('div', 'sh-rows'),
  rangeEl = el('i', 'sh-range'),
  frameEl = el('i', 'sh-frame'),
  handle = el('i', 'sh-handle');
stage.id = 'sheetStage';
gridEl.id = 'grid';
lettersEl.id = 'letters';
bodyEl.id = 'gridBody';
frameEl.id = 'selFrame';
handle.id = 'fillHandle';
headEl.append(lettersEl, frozenEl);
bodyEl.append(rowsEl, rangeEl, frameEl, handle);
gridEl.append(headEl, bodyEl);
stage.appendChild(gridEl);
shellStage.appendChild(stage);
// the sheets: the family's sliding capsule, next to the file's name
const where = head.querySelector('.where'),
  stateEl = where.querySelector('.state'),
  fileBtn = document.getElementById('fileMenu');
const tabSeg = el('div', 'seg sh-tabs'),
  tabPill = el('i', 'pl');
tabSeg.id = 'tabs';
tabSeg.hidden = true;
tabSeg.appendChild(tabPill);
where.insertBefore(tabSeg, stateEl);
// a row of sheets wider than its room scrolls sideways (styles.css): a mouse's wheel, which only turns up and down,
// moves it too
tabSeg.addEventListener(
  'wheel',
  (e) => {
    if (tabSeg.scrollWidth <= tabSeg.clientWidth || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return;
    e.preventDefault();
    tabSeg.scrollLeft += e.deltaY;
  },
  { passive: false }
);
const countEl = el('span', 'count dyn');
countEl.id = 'count';
metaEl.insertBefore(countEl, metaEl.firstChild);
const filterSide = shell.sidePanel('filterPanel', 'filter', '筛选'),
  filterBtn = document.getElementById('filterPanelBtn');
const findBtn = shell.headButton('findBtn', 'search', '查找', '查找 · {Mod+F}');
const infoSide = shell.sidePanel('infoPanel', 'info', '信息'),
  infoBtn = document.getElementById('infoPanelBtn');
[filterSide, infoSide].forEach((p) => p.classList.add('right'));
findBtn.setAttribute('aria-pressed', 'false');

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
const undoBtn = barBtn('undo', 'undo', '撤销 · {Mod+Z}', () => undo()),
  redoBtn = barBtn('redo', 'redo', '重做 · {Mod+Y}', () => redo());
// the dock: which cell, what's in it, and for a range what it adds up to
const refEl = el('span', 'sh-ref dyn');
refEl.id = 'cellRef';
// the formula well, and the box over the cell it edits with: editor.js
const ed = createEditor(editHost()),
  barWrap = ed.well;
const statsEl = el('div', 'sh-stats dyn');
statsEl.id = 'stats';
const viewChip = el('button', 'btn soft sh-viewchip dyn');
viewChip.type = 'button';
viewChip.id = 'clearView';
viewChip.addEventListener('mousedown', (e) => e.preventDefault());
viewChip.addEventListener('click', () => {
  sound();
  clearView();
});
const pill = el('div', 'pill'),
  pillRow = el('div', 'pill-row');
const grp = el('div', 'grp');
grp.append(undoBtn, redoBtn);
pillRow.append(refEl, barWrap, ed.actions, statsEl, viewChip, el('i', 'sep'), grp);
pill.appendChild(pillRow);
const dockRow = el('div', 'dock-row');
dockRow.appendChild(pill);
shell.place(dockRow);
shell.translates(pill);

// ---------- the notice that a format is only for viewing: the family's notice row ----------
const roNotice = shell.notice(
  () =>
    bigView
      ? '只读模式：支持浏览、查找与筛选，不可编辑'
      : origin === 'xlsm'
        ? '当前格式仅支持阅览；如需修改，请另存为 XLSX 工作簿。原文件中的宏脚本不会执行，亦不会写入新文档。'
        : '当前格式仅支持阅览；如需修改，请另存为 XLSX 工作簿。',
  [
    ['另存为…', () => shell.openSaveAs()],
    ['知道了', null],
  ],
  { id: 'readOnlyNotice' }
);
const showReadOnly = (on) => {
  if (on) roNotice.show();
  else roNotice.hide();
};
// an edit in a file that's only for viewing: the notice again, and the family's one sound
const refuse = () => {
  sound();
  // a comparison on screen is only looked at: the sound alone
  if (!asideOf) showReadOnly(true);
};
// the table starts under the top, however tall the notice rows make it
// (the top's own 1px edge lies over the table, so the offset is one less than the top's height)
new ResizeObserver(() =>
  root.style.setProperty('--head-h', Math.round(shell.chrome.getBoundingClientRect().height) - 1 + 'px')
).observe(shell.chrome);

// ---------- drawing: only what's on screen, so a hundred thousand rows feel like ten (grid/draw.js) ----------
let paintRaf = 0;
const grid = createGrid({
  stage,
  gridEl,
  headEl,
  lettersEl,
  frozenEl,
  bodyEl,
  rowsEl,
  NO,
  LH,
  RH,
  sheet: () => sheet(),
  book: () => book,
  opened: () => opened,
  fileRow: (d) => fileRow(d),
  displayCount: () => displayCount(),
  frozenRows: (s) => frozenRows(s),
  hasView: (s) => hasView(s),
  view: (s) => dataRows(s),
  shownCols: (s) => shownCols(s),
  widthOf: (c) => widthOf(c),
  cellRaw: (s, r, c) => cellRaw(s, r, c),
  valueOf: (s, r, c) => valueOf(s, r, c),
  // a text table's header row: right-aligned over a column of numbers, as before
  headerRow: (s, r) => !s.freeze && s.headerOn && r === 0,
  editing: () => ed.active(),
  busy: () => !!drag || !!gripDrag || ed.active(),
  selection: () => ({ ...grid.snap(box()), one: isOne() }),
  openPop: (b, items, pick) => shell.openPop(b, items, pick),
  // a pick from a cell's list goes in as if it had been typed
  pick: (r, c, value) => editCells(at, [{ r, c, text: value }]),
  unhide: (isRow, from, to) => unhide(isRow, from, to),
  follow: (link, r, c) => followLink(link, r, c),
  readRef: (ref) => readRef(ref),
});
function paint(full) {
  grid.paint(full);
}
const askPaint = () => {
  if (paintRaf) return;
  const go = () => {
    if (!paintRaf) return;
    cancelAnimationFrame(paintRaf);
    clearTimeout(go.t);
    paintRaf = 0;
    paint();
  };
  paintRaf = requestAnimationFrame(go);
  go.t = setTimeout(go, 80);
};
stage.addEventListener('scroll', askPaint, { passive: true });
// how many columns it takes to cross the window; it only grows while the sheet is in view, so no selected column goes
function crossWindow(s) {
  let n = 0;
  for (let w = NO; w < stage.clientWidth; n++) w += s.colHidden && s.colHidden.has(n) ? 0 : widthOf(n);
  return across.s === s ? Math.max(n, across.n) : n;
}
new ResizeObserver(() => {
  if (opened && crossWindow(sheet()) > shownCols(sheet())) {
    // whole rows stay whole
    const whole = Math.min(sel.c, sel.c2) === 0 && Math.max(sel.c, sel.c2) >= shownCols(sheet()) - 1;
    layout();
    if (whole) select(sel.r, 0, sel.r2, shownCols(sheet()) - 1, false, false);
  }
  askPaint();
}).observe(stage);
// the body's height: every row under the frozen ones
const bodyHeight = () => grid.rowTop(displayCount()) - grid.frozen.height;
function layout() {
  if (!opened) return;
  const s = sheet();
  across = { s, n: crossWindow(s) };
  measureCols();
  const w = colXs[colXs.length - 1];
  gridEl.style.width = w + 'px';
  bodyEl.style.height = bodyHeight() + 'px';
  root.classList.toggle('has-frozen', hdr() > 0);
  gridEl.classList.toggle('fz-cols', !!(s.freeze && s.freeze.c));
  drawLetters();
  paint(true);
  placeSelection(false);
}
/**
 * Freezes the first `r` rows and `c` columns of the sheet in view (0, 0: none). Saved with an XLSX file.
 */
function setFreeze(r, c) {
  const s = sheet();
  r = Math.max(0, r | 0);
  c = Math.max(0, c | 0);
  const was = s.freeze || null;
  s.freeze = r || c ? { r, c } : null;
  if (!r) s.headerOn = false;
  if (JSON.stringify(was) !== JSON.stringify(s.freeze)) touch(s, 'freeze');
  s.view = null;
  grid.invalidate();
  layout();
}
// a run of hidden rows or columns shown again (the mark between their neighbours), as one step to undo
function unhide(isRow, from, to) {
  if (readOnly) {
    refuse();
    return;
  }
  const s = sheet(),
    set = isRow ? s.rowHidden : s.colHidden;
  if (!set) return;
  const gone = [];
  for (let i = from; i <= to; i++) if (set.delete(i)) gone.push(i);
  if (!gone.length) return;
  const layer = isRow ? 'rows' : 'cols';
  touch(s, layer);
  pushHist({
    layer: {
      undo: () => gone.forEach((i) => set.add(i)),
      redo: () => gone.forEach((i) => set.delete(i)),
    },
  });
  const what = from === to ? '' : '–' + (isRow ? to + 1 : colName(to));
  shell.say(isRow ? T('已显示第 {n} 行', { n: from + 1 + what }) : T('已显示 {c} 列', { c: colName(from) + what }));
}
// a range or a defined name read from the workbook: its values in reading order (an error as null), or null
function readRef(ref) {
  let g = parseRef(ref);
  if (!g && names[String(ref).toUpperCase()]) g = parseRef(names[String(ref).toUpperCase()]);
  if (!g) return null;
  const s = g.sheet ? sheetNamed(g.sheet) : sheet();
  if (!s) return null;
  const out = [];
  const r2 = Math.min(g.r2, Math.max(g.r, s.rows.length - 1)),
    c2 = Math.min(g.c2, g.c + 16383);
  for (let r = g.r; r <= r2; r++)
    for (let c = g.c; c <= c2; c++) {
      try {
        out.push(valueOf(s, r, c));
      } catch {
        out.push(null);
      }
    }
  return out;
}
// a cell's link: a web or mail address asks first (link-ask.js), a place in the workbook is gone to
function followLink(link, r, c) {
  // a target that starts with # is a place in this workbook, however the file stored it
  if (link.url && /^#/.test(String(link.url).trim())) link = { loc: String(link.url).trim().slice(1) };
  if (link.url) {
    let url = String(link.url).trim();
    // a mail address is not opened (no mail program is started from here): it is copied, ready to paste
    const mail = /^mailto:/i.test(url)
      ? url.slice(7).split('?')[0]
      : /^[^@\s:/]+@[^@\s]+\.[^@\s]+$/.test(url)
        ? url
        : null;
    if (mail) {
      let to = mail;
      try {
        to = decodeURIComponent(mail);
      } catch {
        /* kept as written */
      }
      navigator.clipboard.writeText(to).then(
        () => shell.say(T(os({ windows: '已复制邮箱地址', mac: '已拷贝邮箱地址' }))),
        () => {}
      );
      return;
    }
    if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) url = 'https://' + url;
    if (link.loc) url += '#' + link.loc;
    openLink(url, (u) => invoke('open_web_link', { url: u }));
    return;
  }
  let loc = String(link.loc || '').replace(/^#/, '');
  if (names[loc.toUpperCase()]) loc = names[loc.toUpperCase()];
  const g = parseRef(loc);
  if (!g) return;
  const i = g.sheet ? book.findIndex((s) => s.name.toLowerCase() === g.sheet.toLowerCase()) : at;
  if (i < 0) return;
  if (i !== at) switchSheet(i);
  const s = sheet(),
    d = g.r < frozenRows(s) || !hasView(s) ? g.r : dataRows(s).indexOf(g.r) + frozenRows(s);
  if (d < 0) return;
  select(d, g.c, g.r2 > g.r && !hasView(s) ? g.r2 : d, g.c2);
  void r;
  void c;
}
function drawLetters() {
  grid.drawLetters();
}

// ---------- selection: one frame that glides from cell to cell ----------
let sel = { r: 0, c: 0, r2: 0, c2: 0 };
// the handling of cells (handling.js), made once everything it borrows exists
let hd = null;
const box = () => ({
  r1: Math.min(sel.r, sel.r2),
  r2: Math.max(sel.r, sel.r2),
  c1: Math.min(sel.c, sel.c2),
  c2: Math.max(sel.c, sel.c2),
});
const isOne = () => sel.r === sel.r2 && sel.c === sel.c2;
// the frame covers a merged cell whole (grid.snap); among frozen rows and columns it stays with them
function placeSelection(glide = true) {
  grid.placeFrame(grid.snap(box()), { frameEl, rangeEl, handle }, glide, isOne());
  if (hd) hd.drawExtra();
  syncDock();
}
// a merged cell is one cell: selecting inside it selects it, and a move out of it steps past its far edge
function snapMerges(n) {
  const s = sheet();
  if (!s.merges || !s.merges.length || hasView(s)) return n;
  const one = n.r === n.r2 && n.c === n.c2;
  const m = grid.mergeAt(n.r, n.c);
  if (one && m && (n.r !== m.r || n.c !== m.c)) {
    const was = sel;
    if (was.r === was.r2 && was.c === was.c2 && was.r === m.r && was.c === m.c) {
      if (n.c > was.c) n.c = n.c2 = m.c2 + 1;
      else if (n.r > was.r) n.r = n.r2 = m.r2 + 1;
    } else {
      n.r = n.r2 = m.r;
      n.c = n.c2 = m.c;
    }
    return n;
  }
  if (one) return n;
  const b = grid.snap({
    r1: Math.min(n.r, n.r2),
    r2: Math.max(n.r, n.r2),
    c1: Math.min(n.c, n.c2),
    c2: Math.max(n.c, n.c2),
  });
  // the anchor stays at its corner, the other corner grows
  if (n.r <= n.r2) [n.r, n.r2] = [b.r1, b.r2];
  else [n.r, n.r2] = [b.r2, b.r1];
  if (n.c <= n.c2) [n.c, n.c2] = [b.c1, b.c2];
  else [n.c, n.c2] = [b.c2, b.c1];
  return n;
}
function select(r, c, r2 = r, c2 = c, glide = true, follow = true) {
  const maxR = displayCount() - 1,
    maxC = shownCols(sheet()) - 1;
  const fit = (n) => ({
    r: clamp(n.r, 0, maxR),
    c: clamp(n.c, 0, maxC),
    r2: clamp(n.r2, 0, maxR),
    c2: clamp(n.c2, 0, maxC),
  });
  sel = fit(snapMerges(fit({ r, c, r2, c2 })));
  sheet().sel = sel;
  if (hd) hd.selected();
  placeSelection(glide);
  if (follow) reveal(sel.r2, sel.c2);
  if (hooks.selected) hooks.selected();
}
// the cell scrolled into view: below the frozen rows and right of the frozen columns (a frozen cell is always in view)
function reveal(d, c) {
  const pad = 8,
    f = grid.frozen,
    vh =
      stage.clientHeight - parseFloat(getComputedStyle(root).getPropertyValue('--head-h') || 53) - LH - f.height - 96;
  if (d >= f.rows) {
    const top = grid.yOf(d),
      bottom = top + grid.rowHeight(d);
    if (top < stage.scrollTop) stage.scrollTop = top;
    else if (bottom > stage.scrollTop + vh) stage.scrollTop = Math.min(top, bottom - vh);
  }
  if (c >= f.cols) {
    const left = grid.colLeft(c),
      right = left + grid.colWidth(c),
      rw = stage.clientWidth - padNow();
    if (left - NO - f.width < stage.scrollLeft) stage.scrollLeft = left - NO - f.width - pad;
    else if (right > stage.scrollLeft + rw) stage.scrollLeft = right - rw + pad;
  }
}
const panelOn = () => !!document.querySelector('aside.side.on');
const padNow = () => (panelOn() ? 288 : 0);
let dockMode = '';
function setDockMode(mode, change) {
  if (mode === dockMode) {
    change();
    return;
  }
  const first = !dockMode;
  dockMode = mode;
  if (first || reduce) {
    change();
    return;
  }
  pill.getAnimations().forEach((a) => a.cancel());
  const w0 = pill.getBoundingClientRect().width;
  change();
  const w1 = pill.getBoundingClientRect().width;
  if (Math.abs(w0 - w1) < 1) return;
  pill.style.overflow = 'hidden';
  const a = pill.animate([{ width: w0 + 'px' }, { width: w1 + 'px' }], MOVE);
  a.onfinish = a.oncancel = () => {
    pill.style.overflow = '';
  };
  const fresh = mode === 'formula' ? barWrap : mode === 'many' ? statsEl : null;
  if (fresh) fresh.animate([{ opacity: 0 }, { opacity: 1 }], { ...MOVE, delay: 60, fill: 'backwards' });
}
function tweenDock(change) {
  if (reduce || drag) {
    change();
    return;
  }
  pill.getAnimations().forEach((a) => a.cancel());
  const w0 = pill.getBoundingClientRect().width;
  change();
  const w1 = pill.getBoundingClientRect().width;
  if (Math.abs(w0 - w1) < 1) return;
  pill.style.overflow = 'hidden';
  const a = pill.animate([{ width: w0 + 'px' }, { width: w1 + 'px' }], MOVE);
  a.onfinish = a.oncancel = () => {
    pill.style.overflow = '';
  };
}
function syncDock() {
  if (!opened) return;
  // while a cell is typed in, the dock stays on that cell, also when a formula points at another sheet
  const typed = ed.editing();
  if (typed) {
    refEl.textContent = colName(typed.c) + (typed.r + 1);
    ed.selectionChanged();
    return;
  }
  const s = sheet(),
    b = box(),
    // (several blocks chosen with Ctrl count as many cells, even when the last one is a single cell)
    one = isOne() && !(hd && hd.many()),
    here_ = cellRaw(s, fileRow(sel.r), sel.c),
    isF = !!(here_ && typeof here_ === 'object' && here_.f != null);
  setDockMode(!one ? 'many' : isF ? 'formula' : 'plain', () => {
    root.classList.toggle('many', !one);
    root.classList.toggle('plain-cell', one && !isF);
  });
  refEl.textContent = isOne()
    ? colName(sel.c) + (fileRow(sel.r) + 1)
    : `${colName(b.c1)}${fileRow(b.r1) + 1}:${colName(b.c2)}${fileRow(b.r2) + 1}`;
  if (one) statsEl.textContent = '';
  ed.selectionChanged();
  // the figures for the selection, those chosen in the dock's list (handling.js)
  if (!one && hd) {
    if (dockMode === 'many' && !drag) tweenDock(hd.stats);
    else hd.stats();
  }
  const active = hasView(s);
  root.classList.toggle('viewing', active);
  if (active)
    viewChip.textContent = T('显示 {shown} / {all} 行 · 清除', {
      shown: dataRows(s).length,
      all: s.rows.length - hdr(),
    });
  undoBtn.disabled = hAt <= 0;
  redoBtn.disabled = hAt >= history.length - 1;
  const rows = s.rows.length,
    cols = colCount(s);
  countEl.textContent = T('{rows} 行 · {cols} 列', { rows: num(rows), cols });
  // the format bar shows the selected cell's style
  fmt.sync();
}

// ---------- pointer ----------
// the cell under the pointer: { d, c } (display row, column), frozen rows and columns where they stay (grid/draw.js)
function hit(e) {
  return grid.hitAt(e.clientX, e.clientY);
}
let drag = null;
// the frozen rows (in the head) and the body take the pointer alike
function cellsDown(e) {
  if (e.button) return;
  // pictures and charts over the cells, and the list arrow, are not cells
  if (e.target.closest('.x-obj, .x-dd')) return;
  if (ed.active()) ed.finish(true);
  shell.closePop();
  const host = e.currentTarget;
  if (e.target === handle) {
    e.preventDefault();
    if (readOnly) {
      refuse();
      return;
    }
    host.setPointerCapture(e.pointerId);
    drag = { t: 'fill', start: { ...grid.snap(box()) } };
    return;
  }
  const no = e.target.closest('.sh-no');
  if (no) {
    const d = +no.parentElement.dataset.d;
    host.setPointerCapture(e.pointerId);
    select(d, 0, d, shownCols(sheet()) - 1, true, false);
    drag = { t: 'rows', d };
    e.preventDefault();
    return;
  }
  // the selection's border dragged, or Ctrl adding another block (handling.js)
  if (hd && hd.pointerDown(e)) return;
  const h = hit(e);
  if (e.shiftKey) select(sel.r, sel.c, h.d, h.c);
  else select(h.d, h.c, h.d, h.c, true, !h.head);
  host.setPointerCapture(e.pointerId);
  drag = { t: 'cells' };
  e.preventDefault();
  stage.focus({ preventScroll: true });
}
function cellsMove(e) {
  if (!drag) return;
  const h = hit(e);
  if (drag.t === 'cells') {
    if (h.d !== sel.r2 || h.c !== sel.c2) select(sel.r, sel.c, h.d, h.c, false);
  } else if (drag.t === 'rows') select(drag.d, 0, h.d, shownCols(sheet()) - 1, false, false);
  else if (drag.t === 'fill') {
    const b = drag.start,
      down = h.d > b.r2 ? h.d - b.r2 : 0,
      right = h.c > b.c2 ? h.c - b.c2 : 0;
    drag.to = down >= right ? { r2: Math.max(b.r2, h.d), c2: b.c2 } : { r2: b.r2, c2: Math.max(b.c2, h.c) };
    const g = grid.boxRect({ r1: b.r1, c1: b.c1, r2: drag.to.r2, c2: drag.to.c2 });
    frameEl.classList.add('still');
    frameEl.style.transform = `translate(${g.x}px, ${g.y}px)`;
    frameEl.style.width = g.w + 'px';
    frameEl.style.height = g.h + 'px';
  }
}
const endDrag = (e) => {
  if (drag && drag.t === 'fill') {
    if (drag.to) fill(drag.start, drag.to, !!(e && modKey(e)));
    else placeSelection();
  }
  drag = null;
};
for (const host of [bodyEl, frozenEl]) {
  host.addEventListener('pointerdown', cellsDown);
  host.addEventListener('pointermove', cellsMove);
  host.addEventListener('pointerup', endDrag);
  host.addEventListener('pointercancel', endDrag);
  host.addEventListener('dblclick', (e) => {
    // the fill handle double-clicked fills down as far as the column beside it goes
    if (e.target === handle) {
      if (hd) hd.fillToEnd();
      return;
    }
    if (e.target.closest('.sh-no, .x-obj, .x-dd')) return;
    startEdit();
  });
}
// the letters: click takes the column, drag the edge sets its width, the small arrow opens what you can do with it
let gripDrag = null;
lettersEl.addEventListener('pointerdown', (e) => {
  if (e.button) return;
  if (ed.active()) ed.finish(true);
  const g = e.target.dataset && e.target.dataset.grip;
  if (g != null) {
    e.preventDefault();
    lettersEl.setPointerCapture(e.pointerId);
    gripDrag = { c: +g, x: e.clientX, w: widthOf(+g) };
    root.classList.add('resizing');
    return;
  }
  if (e.target.closest('.sh-more')) return;
  const l = e.target.closest('.sh-letter');
  if (!l) {
    if (e.target.classList.contains('sh-corner')) select(0, 0, displayCount() - 1, shownCols(sheet()) - 1, true, false);
    return;
  }
  const c = +l.dataset.c;
  select(0, c, displayCount() - 1, c, true, false);
});
lettersEl.addEventListener('pointermove', (e) => {
  if (!gripDrag) return;
  sheet().widths[gripDrag.c] = clamp(gripDrag.w + e.clientX - gripDrag.x, MINW, 560);
  // wrapped text in the column may now take more lines or fewer
  grid.invalidate();
  measureCols();
  gridEl.style.width = colXs[colXs.length - 1] + 'px';
  bodyEl.style.height = bodyHeight() + 'px';
  drawLetters();
  paint(true);
  placeSelection(false);
});
const endGrip = () => {
  if (!gripDrag) return;
  touch(sheet(), 'cols');
  gripDrag = null;
  root.classList.remove('resizing');
};
lettersEl.addEventListener('pointerup', endGrip);
lettersEl.addEventListener('pointercancel', endGrip);
lettersEl.addEventListener('dblclick', (e) => {
  const g = e.target.dataset && e.target.dataset.grip;
  if (g != null) fitColumn(+g);
});
lettersEl.addEventListener('click', (e) => {
  const m = e.target.closest('.sh-more');
  if (m) {
    sound();
    columnMenu(+m.dataset.more, m);
  }
});
lettersEl.addEventListener('contextmenu', (e) => {
  const l = e.target.closest('.sh-letter');
  if (l) {
    e.preventDefault();
    columnMenu(+l.dataset.c, l);
  }
});
// a right click on the cells (frozen ones too): the cell menu; on a row number: the row's (handling.js)
const cellsMenu = (e) => {
  e.preventDefault();
  if (e.target.closest('.x-obj')) return;
  const b = box(),
    no = e.target.closest('.sh-no');
  if (no) {
    const d = +no.parentElement.dataset.d;
    if (d < b.r1 || d > b.r2 || b.c1 !== 0) select(d, 0, d, shownCols(sheet()) - 1, true, false);
    rowMenu(sel.r, e);
    return;
  }
  const h = hit(e);
  if (h.d < b.r1 || h.d > b.r2 || h.c < b.c1 || h.c > b.c2) select(h.d, h.c, h.d, h.c, true, !h.head);
  hd.cellMenu(e.clientX, e.clientY);
};
bodyEl.addEventListener('contextmenu', cellsMenu);
frozenEl.addEventListener('contextmenu', cellsMenu);
const meter = document.createElement('canvas').getContext('2d');
// guessed widths for columns the file gives none: shown like any width, and also kept in s.autoW so the
// writer can tell them from widths the file or the user set (a width still equal to its guess is not written)
function autoWidths(s) {
  if (!s.autoW) s.autoW = {};
  meter.font = `13px ${getComputedStyle(root).getPropertyValue('--font-text')}`;
  const n = colCount(s),
    limit = Math.min(s.rows.length, 200);
  for (let c = 0; c < n; c++) {
    if (s.widths[c] != null) continue;
    let w = 0;
    for (let r = 0; r < limit; r++) {
      const x = cellRaw(s, r, c);
      if (x == null || x === '') continue;
      w = Math.max(w, meter.measureText(shownText(textOf(s, r, c))).width);
    }
    if (w) s.widths[c] = s.autoW[c] = clamp(Math.ceil(w) + 24, 64, 320);
  }
}
function fitColumn(c) {
  const s = sheet();
  meter.font = `13px ${getComputedStyle(root).getPropertyValue('--font-text')}`;
  let w = 0;
  const limit = Math.min(s.rows.length, 2000);
  for (let r = 0; r < limit; r++) w = Math.max(w, meter.measureText(shownText(textOf(s, r, c))).width);
  s.widths[c] = clamp(Math.ceil(w) + 22, MINW, 560);
  touch(s, 'cols');
  layout();
}
// the column's menu (the letter's arrow or a right click) and the row number's: handling.js
function columnMenu(c, anchor) {
  shell.closePop();
  const b = box();
  if (c < b.c1 || c > b.c2) select(0, c, displayCount() - 1, c, true, false);
  hd.columnMenu(c, anchor);
}
function rowMenu(d, e) {
  hd.rowMenu(e.clientX, e.clientY);
}

// ---------- editing: the box over the cell and the well in the dock (editor.js) ----------
const startEdit = (first) => ed.start(first);
/** Text still being typed, in the cell or in the well, goes into the sheet before anything reads it: before Save As
 *  writes the file and before closing asks whether there's unsaved work. */
function commitTyping() {
  if (opened) ed.commit();
}
// typed entries into cells of sheet `si`, as one change. A line break (Alt+Enter) turns on the cell's wrapping
function editCells(si, list) {
  const s = book[si];
  applyCells(
    list.map(({ r, c, text }) => {
      const old = cellRaw(s, r, c),
        x = { s: si, r, c, old: old === undefined ? '' : old, now: fromTyped(text, old, true) };
      if (text.includes('\n') && isBook()) x.sty = withStyle(book, styleIdAt(book, s, r, c), { wrap: true });
      return x;
    })
  );
}
// the displayed rows (first and last) that file rows r1..r2 of the sheet in view are on; null when none is shown
function shownSpan(r1, r2) {
  const s = sheet();
  if (!hasView(s)) return [r1, r2];
  const list = dataRows(s),
    end = Math.max(s.rows.length, hdr());
  let d1 = Infinity,
    d2 = -Infinity;
  // the rows that stay at the top are where they are
  if (r1 < hdr()) {
    d1 = r1;
    d2 = Math.min(r2, hdr() - 1);
  }
  list.forEach((r, i) => {
    if (r >= r1 && r <= r2) {
      d1 = Math.min(d1, i + hdr());
      d2 = Math.max(d2, i + hdr());
    }
  });
  if (r2 >= end) {
    d1 = Math.min(d1, hdr() + list.length + Math.max(0, r1 - end));
    d2 = Math.max(d2, hdr() + list.length + (r2 - end));
  }
  return d1 <= d2 ? [d1, d2] : null;
}
// what the editor needs from the page (editor.js createEditor)
function editHost() {
  return {
    opened: () => opened,
    readOnly: () => readOnly,
    refuse: () => refuse(),
    book: () => book,
    at: () => at,
    sel: () => sel,
    fileRow: (d) => fileRow(d),
    size: () => ({ rows: displayCount(), cols: shownCols(sheet()) }),
    source: (si, r, c) => sourceOf(cellRaw(book[si], r, c)),
    raw: (si, r, c) => cellRaw(book[si], r, c),
    write: (si, list) => editCells(si, list),
    apply: (si, list) =>
      applyCells(
        list.map(({ r, c, now }) => {
          const old = cellRaw(book[si], r, c);
          return { s: si, r, c, old: old === undefined ? '' : old, now };
        })
      ),
    select: (r, c, r2, c2) => select(r, c, r2, c2),
    reveal: (d, c) => reveal(d, c),
    switchTo: (i) => switchSheet(i, true),
    stage: () => stage,
    layer: () => bodyEl,
    grids: () => [bodyEl, frozenEl],
    hit: (e) => hit(e),
    // the cell (a merged one whole) in the layer it is drawn in: the frozen rows' or the body's (grid/draw.js)
    cellBox(d, c) {
      if (c >= colXs.length - 1) return null;
      const b = grid.boxRect(grid.snap({ r1: d, r2: d, c1: c, c2: c }));
      return { layer: b.home, x: b.x, y: b.y, w: b.w, h: b.h };
    },
    // file rows r1..r2, columns c1..c2 of the sheet in view, in the body's coordinates (the part below the frozen rows)
    rangeRect(r1, c1, r2, c2) {
      const n = colXs.length - 1;
      if (c1 >= n) return null;
      const span = shownSpan(r1, r2);
      if (!span) return null;
      const d1 = Math.max(span[0], hdr()),
        d2 = Math.min(span[1], displayCount() - 1);
      if (d2 < d1) return null;
      const b = grid.boxRect({ r1: d1, r2: d2, c1, c2: Math.min(c2, n - 1) });
      return { x: b.x, y: b.y, w: b.w, h: b.h };
    },
    // the part of the grid's body in sight, in its own coordinates: under the letters and the header row, right of
    // the row numbers, left of an open side panel, above the dock
    view() {
      const b = bodyEl.getBoundingClientRect(),
        st = stage.getBoundingClientRect(),
        dock = pill.getBoundingClientRect();
      return {
        left: st.left - b.left + NO,
        top: headEl.getBoundingClientRect().bottom - b.top,
        right: st.right - b.left - padNow(),
        bottom: (dock.height ? dock.top : st.bottom) - b.top - 8,
      };
    },
    editingChanged: (on) => typingClass(on),
    say: (t) => shell.say(t),
  };
}

// ---------- files: comparing, quiet notes about cells, unsaved work kept, very large tables (files.js) ----------
/**
 * Shows `view.book` (a comparison, compare.js) in place of the workbook, only for looking; aside(null) brings the
 * workbook back as it was: its sheet, selection and scroll. `drop`: the workbook is going away, nothing is brought back.
 */
function aside(view, drop = false) {
  let back = null;
  if (view) {
    if (!opened) return false;
    if (ed.active()) ed.finish(true);
    if (!asideOf) asideOf = { book, at, sel, readOnly, top: stage.scrollTop, left: stage.scrollLeft };
    hooks.closePanel?.();
    closeFind();
    book = view.book;
    at = 0;
    sel = sheet().sel;
    readOnly = true;
  } else {
    back = asideOf;
    if (!back) return false;
    asideOf = null;
    if (drop) return true;
    if (ed.active()) ed.finish(false);
    book = back.book;
    at = back.at;
    sel = back.sel;
    readOnly = back.readOnly;
  }
  cache = new Map();
  if (view) book.forEach(autoWidths);
  drawTabs();
  stage.scrollTop = 0;
  stage.scrollLeft = 0;
  afterChange();
  layout();
  if (back) {
    stage.scrollTop = back.top;
    stage.scrollLeft = back.left;
  }
  syncDock();
  return true;
}
function filesHost() {
  const real = () => (asideOf ? asideOf.book : book);
  return {
    ...editHost(),
    shell,
    grid: () => grid,
    stage: () => stage,
    book: real,
    at: () => (asideOf ? asideOf.at : at),
    sheet: () => sheet(),
    kind: () => kind,
    path: () => (shell.doc && shell.doc.path) || '',
    name: () => (shell.doc && shell.doc.name) || '',
    readOnly: () => readOnly,
    bigView: () => bigView,
    cut: () => book.some((s) => s.cut),
    commit: () => commitTyping(),
    frozenRows: (s) => frozenRows(s),
    raw: (s, r, c) => cellRaw(s, r, c),
    value: (s, r, c) => valueOf(s, r, c),
    // what the cell shows, as the grid draws it (its number format, or General's width)
    text: (s, r, c) => grid.displayText(r, c, s),
    makeSheet: (name, rows, widths, x, raw) => makeSheet(name, rows, widths, x, raw),
    aside: (view, drop) => aside(view, drop),
    select: (r, c) => select(r, c, r, c, false),
    reveal: (d, c) => reveal(d, c),
    // file rows of the sheet in view from the top of the rows in sight to their bottom
    visibleRows() {
      const v = grid.visibleRange(),
        n = displayCount();
      return [fileRow(Math.min(v.r1, n - 1)), fileRow(Math.max(0, Math.min(v.r2, n - 1)))];
    },
    apply: (si, list) =>
      applyCells(
        list.map(({ r, c, now, sty }) => {
          const old = cellRaw(book[si], r, c);
          return { s: si, r, c, old: old === undefined ? '' : old, now, sty };
        })
      ),
    hist: () => ({ list: history, at: hAt, saved: savedAt }),
    pushHist: (e) => pushHist(e),
    afterChange: () => afterChange(),
    drawTabs: () => drawTabs(),
    switchTo: (i) => {
      if (i !== at) switchSheet(i);
      else layout();
    },
    flash(list) {
      const s = sheet();
      s.flash = new Set(list.map(([r, c]) => r + ',' + c));
      grid.invalidate();
      paint(true);
      setTimeout(() => delete s.flash, 1700);
    },
    newBook: () => makeBook(),
  };
}
files = initFiles(filesHost());

// ---------- undo: every change the file would see ----------
// A workbook's sheet also remembers each cell's own XML (`x.src`), kept while the cell is as it was, and its style
// (`x.sty`), kept always; a text table remembers each row as it was written (`raw`). Edits and undo look after both.
let history = [{}],
  hAt = 0,
  savedAt = 0,
  moveSeq = 0;
function afterChange(full = true) {
  cache = new Map();
  book.forEach((s) => {
    s.view = null;
  });
  grid.invalidate();
  measureCols();
  bodyEl.style.height = bodyHeight() + 'px';
  gridEl.style.width = colXs[colXs.length - 1] + 'px';
  if (full) {
    drawLetters();
    paint(true);
  }
  placeSelection(false);
  shell.changed();
  renderPanels();
  if (!asideOf && files) files.changed();
}
function pushHist(entry) {
  history = history.slice(0, hAt + 1);
  history.push(entry);
  hAt = history.length - 1;
  if (savedAt > hAt) savedAt = -1;
  afterChange();
}
function setCell(s, r, c, value, src) {
  while (s.rows.length <= r) s.rows.push([]);
  const row = s.rows[r];
  while (row.length <= c) row.push('');
  row[c] = value;
  if (s.x) {
    const so = s.x.src[r] || (s.x.src[r] = []);
    so[c] = src;
    s.x.touched = true;
  }
}
const srcOf = (s, r, c) => (s.x && s.x.src[r] ? s.x.src[r][c] : undefined);
// a cell's own style id (s.sty), set with a change of its value (a typed line break turns on wrapping)
function setSty(s, r, c, id) {
  if (!s.sty) s.sty = [];
  (s.sty[r] || (s.sty[r] = []))[c] = id;
  touch(s, 'sty');
}
// `layer` ({ undo, redo }): a change of the sheet's layers made with the cells, undone and redone with them
function applyCells(list, layer) {
  if (readOnly) {
    refuse();
    return;
  }
  // the shape too: undo gives a row back its length and the sheet its row count, so a file comes back as it was
  for (const x of list) {
    const s = book[x.s];
    x.oldSrc = srcOf(s, x.r, x.c);
    x.wasTouched = s.x ? s.x.touched : false;
    x.rowsLen = s.rows.length;
    x.rowLen = s.rows[x.r] ? s.rows[x.r].length : -1;
    setCell(s, x.r, x.c, x.now);
    if (x.sty !== undefined) {
      x.oldSty = s.sty && s.sty[x.r] ? s.sty[x.r][x.c] : undefined;
      setSty(s, x.r, x.c, x.sty);
    }
  }
  pushHist(layer ? { cells: list, layer } : { cells: list });
}
const snap = (s) => ({
  rows: s.rows,
  widths: { ...s.widths },
  raw: s.raw,
  x: s.x && { ...s.x },
  layers: snapLayers(s),
});
const restore = (s, o) => {
  s.rows = o.rows;
  s.widths = { ...o.widths };
  s.raw = o.raw;
  if (o.x) s.x = { ...o.x };
  restoreLayers(s, o.layers);
};
function undo() {
  if (ed.active()) ed.finish(true);
  if (hAt <= 0 || asideOf) return;
  const h = history[hAt];
  hAt--;
  if (h.cells)
    for (const x of [...h.cells].reverse()) {
      const s = book[x.s];
      setCell(s, x.r, x.c, x.old, x.oldSrc);
      if (x.sty !== undefined) setSty(s, x.r, x.c, x.oldSty);
      if (x.rowLen >= 0) s.rows[x.r].length = x.rowLen;
      s.rows.length = x.rowsLen;
      if (s.x) s.x.touched = x.wasTouched;
    }
  if (h.layer) h.layer.undo();
  else if (!h.cells) h.swapAll.forEach((o, i) => restore(book[i], o));
  afterChange();
}
function redo() {
  if (hAt >= history.length - 1 || asideOf) return;
  hAt++;
  const h = history[hAt];
  if (h.cells)
    for (const x of h.cells) {
      setCell(book[x.s], x.r, x.c, x.now);
      if (x.sty !== undefined) setSty(book[x.s], x.r, x.c, x.sty);
    }
  if (h.layer) h.layer.redo();
  else if (!h.cells) h.afterAll.forEach((o, i) => restore(book[i], o));
  afterChange();
}
// every sheet may point here, so undo has to bring all of them back
function structuralAll(run) {
  if (readOnly) {
    refuse();
    return;
  }
  const before = book.map(snap);
  book.forEach((s) => {
    s.rows = s.rows.map((r) => (r ? r.slice() : []));
    if (s.raw) s.raw = s.raw.map((o) => o && { ...o, orig: o.orig.slice(), q: o.q && o.q.slice() });
    if (s.x)
      s.x = {
        ...s.x,
        src: s.x.src.map((r) => (r ? r.slice() : [])),
        sty: s.x.sty.map((r) => (r ? r.slice() : [])),
        rowAttr: s.x.rowAttr.slice(),
        moves: s.x.moves.slice(),
      };
  });
  run(sheet());
  pushHist({ swapAll: before, afterAll: book.map(snap) });
}
// what sheets hold besides cells (styles, sizes, merges, links, notes, rules, pictures, charts) moves with the rows or
// columns of sheet `name`; on other sheets only what points at it. A layer whose links or rules changed is written again
const LINKED = ['links', 'dv', 'cf'];
const layerSig = (s, k) =>
  JSON.stringify(s[k] instanceof Map ? [...s[k]] : s[k] || null, (key, v) => (key[0] === '_' ? undefined : v));
function moveAllFormulas(name, isRow, at_, by) {
  for (const s of book) {
    const was = LINKED.map((k) => layerSig(s, k));
    shiftLayers(s, isRow, at_, by, name);
    LINKED.forEach((k, i) => was[i] !== layerSig(s, k) && touch(s, k));
  }
  for (const s of book)
    for (let r = 0; r < s.rows.length; r++) {
      const row = s.rows[r];
      if (!row) continue;
      for (let i = 0; i < row.length; i++) {
        const x = row[i];
        if (x && typeof x === 'object' && x.f != null) {
          const f = moveRefs(x.f, name, s.name, isRow, at_, by);
          if (f !== x.f) {
            row[i] = { ...x, f };
            if (s.x) {
              if (s.x.src[r]) s.x.src[r][i] = undefined;
              s.x.touched = true;
            }
          }
        }
      }
    }
}
const noteMove = (s, isRow, at_, by) => {
  if (s.x) {
    s.x.moves.push({ isRow, at: at_, by, seq: ++moveSeq });
    s.x.touched = true;
  }
};
function insertRow(r) {
  structuralAll((s) => {
    s.rows.splice(r, 0, []);
    if (s.raw) s.raw.splice(r, 0, undefined);
    if (s.x) {
      s.x.src.splice(r, 0, []);
      s.x.rowAttr.splice(r, 0, undefined);
    }
    noteMove(s, true, r, 1);
    moveAllFormulas(s.name, true, r, 1);
  });
}
function deleteRow(r) {
  structuralAll((s) => {
    if (r >= s.rows.length) return;
    s.rows.splice(r, 1);
    if (s.raw) s.raw.splice(r, 1);
    if (s.x) {
      s.x.src.splice(r, 1);
      s.x.rowAttr.splice(r, 1);
    }
    noteMove(s, true, r, -1);
    moveAllFormulas(s.name, true, r, -1);
  });
}
function shiftWidths(s, c, by) {
  const shift = (m) => {
    const w = {};
    for (const k in m) {
      const i = +k;
      if (by < 0 && i === c) continue;
      w[i >= c + (by < 0 ? 1 : 0) ? i + by : i] = m[k];
    }
    return w;
  };
  s.widths = shift(s.widths);
  if (s.autoW) s.autoW = shift(s.autoW);
}
const spliceRow = (arr, c, by) => {
  if (arr && arr.length > c) {
    if (by > 0) arr.splice(c, 0, undefined);
    else arr.splice(c, 1);
  }
};
function insertCol(c) {
  structuralAll((s) => {
    s.rows.forEach((r, i) => {
      if (r.length > c) r.splice(c, 0, '');
      if (s.raw && s.raw[i] && s.raw[i].orig.length > c) {
        s.raw[i].orig.splice(c, 0, '');
        spliceRow(s.raw[i].q, c, 1);
      }
    });
    if (s.x) s.x.src.forEach((r) => spliceRow(r, c, 1));
    shiftWidths(s, c, 1);
    noteMove(s, false, c, 1);
    moveAllFormulas(s.name, false, c, 1);
  });
}
function deleteCol(c) {
  structuralAll((s) => {
    s.rows.forEach((r, i) => {
      if (r.length > c) r.splice(c, 1);
      if (s.raw && s.raw[i] && s.raw[i].orig.length > c) {
        s.raw[i].orig.splice(c, 1);
        spliceRow(s.raw[i].q, c, -1);
      }
    });
    if (s.x) s.x.src.forEach((r) => spliceRow(r, c, -1));
    shiftWidths(s, c, -1);
    noteMove(s, false, c, -1);
    moveAllFormulas(s.name, false, c, -1);
  });
}
function clearCells() {
  if (readOnly) {
    refuse();
    return;
  }
  const s = sheet(),
    b = box(),
    list = [];
  for (let d = b.r1; d <= b.r2; d++) {
    const r = fileRow(d);
    if (r >= s.rows.length) continue;
    for (let c = b.c1; c <= b.c2; c++) {
      const old = cellRaw(s, r, c);
      if (old != null && old !== '') list.push({ s: at, r, c, old, now: '' });
    }
  }
  if (list.length) applyCells(list);
}
// dragging the corner: a series carries on, anything else repeats (handling.js); `copy` (Ctrl+D, Ctrl+R) copies only
function fill(b, to, ctrl = false, copy = false) {
  hd.fill(b, to, ctrl, copy);
}
// Ctrl + arrow: to the end of this run of filled cells, or across the gap to the next one
const isFilled = (d, c) => {
  const s = sheet(),
    r = fileRow(d);
  return r < s.rows.length && textOf(s, r, c) !== '';
};
function edgeFrom(d, c, dr, dc) {
  const lastD = displayCount() - 1,
    lastC = shownCols(sheet()) - 1,
    inside = (a, b) => a >= 0 && a <= lastD && b >= 0 && b <= lastC;
  let a = d + dr,
    b = c + dc;
  if (!inside(a, b)) return [d, c];
  if (isFilled(d, c) && isFilled(a, b)) {
    while (inside(a + dr, b + dc) && isFilled(a + dr, b + dc)) {
      a += dr;
      b += dc;
    }
    return [a, b];
  }
  while (inside(a, b) && !isFilled(a, b)) {
    a += dr;
    b += dc;
  }
  if (inside(a, b)) return [a, b];
  if (dr > 0) return [Math.max(d, hdr() + dataRows(sheet()).length - 1), c];
  if (dc > 0) return [d, Math.max(c, colCount(sheet()) - 1)];
  return [dr ? 0 : d, dc ? 0 : c];
}
// Ctrl+D and Ctrl+R: copy down or right into the selection; a single cell copies from its neighbour
function fillShort(down) {
  const b = box(),
    one = isOne();
  if (down) {
    if (one) {
      if (b.r1 < 1) return;
      fill({ r1: b.r1 - 1, r2: b.r1 - 1, c1: b.c1, c2: b.c2 }, { r2: b.r1, c2: b.c2 }, false, true);
    } else if (b.r2 > b.r1) fill({ r1: b.r1, r2: b.r1, c1: b.c1, c2: b.c2 }, { r2: b.r2, c2: b.c2 }, false, true);
  } else if (one) {
    if (b.c1 < 1) return;
    fill({ r1: b.r1, r2: b.r2, c1: b.c1 - 1, c2: b.c1 - 1 }, { r2: b.r2, c2: b.c1 }, false, true);
  } else if (b.c2 > b.c1) fill({ r1: b.r1, r2: b.r2, c1: b.c1, c2: b.c1 }, { r2: b.r2, c2: b.c2 }, false, true);
}
// Alt+=: a sum of the numbers right above, or else to the left, ready to confirm
function autoSum() {
  const s = sheet(),
    num = (d, c) => {
      const r = fileRow(d);
      if (r >= s.rows.length) return false;
      try {
        return typeof valueOf(s, r, c) === 'number';
      } catch {
        return false;
      }
    };
  const d = sel.r,
    c = sel.c;
  let a = d - 1,
    text = null;
  while (a >= 0 && num(a, c)) a--;
  if (a + 1 < d) text = `=SUM(${colName(c)}${fileRow(a + 1) + 1}:${colName(c)}${fileRow(d - 1) + 1})`;
  else {
    let l = c - 1;
    while (l >= 0 && num(d, l)) l--;
    if (l + 1 < c) text = `=SUM(${colName(l + 1)}${fileRow(d) + 1}:${colName(c - 1)}${fileRow(d) + 1})`;
  }
  startEdit(text || '=SUM()');
}
const typingNow = () => ed.active() || (/INPUT|TEXTAREA/.test(document.activeElement.tagName) && !ed.parked());
// the clipboard as text and as an HTML table with the cells' looks; a cut moves the cells when it is pasted (handling.js)
addEventListener('copy', (e) => hd.onCopy(e, false));
addEventListener('cut', (e) => hd.onCopy(e, true));
function pasteText(text) {
  if (readOnly) {
    refuse();
    return;
  }
  const grid = parseClipboard(text),
    s = sheet(),
    b = box(),
    list = [];
  grid.forEach((row, i) => {
    const r = fileRow(b.r1 + i);
    row.forEach((t, j) => {
      const c = b.c1 + j,
        old = cellRaw(s, r, c);
      list.push({ s: at, r, c, old: old === undefined ? '' : old, now: fromTyped(t, old) });
    });
  });
  if (!grid.length) return;
  sel = {
    r: b.r1,
    c: b.c1,
    r2: b.r1 + grid.length - 1,
    c2: b.c1 + grid.reduce((m, row) => Math.max(m, row.length), 1) - 1,
  };
  applyCells(list);
}
addEventListener('paste', (e) => hd.onPaste(e));

// ---------- filter and sort: the panel. The file underneath stays as it is ----------
function viewChanged() {
  const s = sheet();
  s.view = null;
  stage.scrollTop = 0;
  select(hdr(), sel.c, hdr(), sel.c, false);
  layout();
  renderPanels();
}
function clearView() {
  const s = sheet();
  s.sort = null;
  s.filters = {};
  viewChanged();
}

// ---------- the panels: the family's side panels, one per button ----------
function renderPanels() {
  for (const [side, info] of [
    [filterSide, false],
    [infoSide, true],
  ]) {
    if (!side.classList.contains('on') || !opened) continue;
    // the filter panel's values, counts and sort (panels/filter.js)
    if (!info) {
      hooks.drawFilter?.(side);
      continue;
    }
    side.textContent = '';
    const body = el('div', 'side-body');
    side.append(el('h3', 'dyn', T('信息')), body);
    panelInfo(body);
  }
  // the other panels: conditional formats, comments, charts, pivot tables (panels/index.js)
  if (hooks.drawPanels) hooks.drawPanels();
  syncPads();
}
function panelInfo(body) {
  const s = sheet(),
    dl = el('dl', 'info-list'),
    row = (k, v) => {
      if (v == null || v === '') return;
      const d = el('div');
      d.append(el('dt', 'dyn', T(k)), el('dd', 'dyn', v));
      dl.appendChild(d);
    };
  // a database's table that was cut: the rows shown of the rows it has (its header row counted in both, as everywhere)
  row('格式', FORMAT_NAMES[kind] || kind.toUpperCase());
  if (book.length > 1) row('工作表数量', String(book.length));
  row('行数', s.cut ? num(s.rows.length) + ' / ' + num(s.cut + 1) : num(s.rows.length));
  row('列数', String(colCount(s)));
  row('文件大小', money(fileSize));
  if (csvInfo) row('分隔符', T(csvInfo.d === ',' ? '逗号 ( , )' : csvInfo.d === '\t' ? '制表符 (Tab)' : '分号 ( ; )'));
  // what the sheet holds besides its values (grid/draw.js draws them)
  let formulas = 0;
  for (const r_ of s.rows) if (r_) for (const x of r_) if (x && typeof x === 'object' && x.f != null) formulas++;
  let lists = 0;
  for (const v of s.dv || [])
    if ((v.list && v.list.length) || v.src)
      for (const g of v.ranges || []) lists += (Math.min(g.r2, s.rows.length + 99) - g.r + 1) * (g.c2 - g.c + 1);
  const objs = s.objs || [],
    charts = objs.filter((o) => o.kind === 'chart').length || (extras && extras.charts) || 0,
    pics = objs.filter((o) => o.kind === 'pic').length;
  if (formulas) row('公式', T('{n} 个', { n: num(formulas) }));
  if (s.notes && s.notes.size) row('批注', T('{n} 条', { n: num(s.notes.size) }));
  if (s.links && s.links.size) row('超链接', T('{n} 个', { n: num(s.links.size) }));
  if (lists) row('下拉选项', T('{n} 处', { n: num(lists) }));
  if (s.cf && s.cf.length) row('条件格式', T('{n} 条规则', { n: s.cf.length }));
  if (charts) row('内嵌图表', T('{n} 个', { n: charts }));
  if (extras && extras.pivots) row('数据透视表', T('{n} 个', { n: extras.pivots }));
  if (pics) row('图片', T('{n} 张', { n: pics }));
  if (s.freeze && (s.freeze.r || s.freeze.c)) row('冻结窗格', colName(s.freeze.c || 0) + ((s.freeze.r || 0) + 1));
  if (extras && extras.macros) row('宏与脚本', T('包含（已禁用）'));
  body.appendChild(dl);
  if (csvInfo) {
    const box_ = el('div'),
      chips = el('div', 'chips sh-enc');
    [
      ['utf-8', 'UTF-8'],
      ['gbk', 'GBK'],
      ['big5', 'Big5'],
      ['shift_jis', 'SJIS'],
    ].forEach(([k, t]) => {
      const b = el('button', 'chip', t);
      b.type = 'button';
      b.id = 'enc-' + k;
      b.setAttribute('aria-pressed', String(k === csvInfo.enc));
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => {
        sound();
        rereadAs(k);
      });
      chips.appendChild(b);
    });
    box_.append(el('span', 'side-label dyn', T('字符编码')), chips);
    body.appendChild(box_);
  }
}
// the same bytes read in another encoding: what fixes a garbled CSV. Unsaved edits are asked about first
function rereadAs(enc) {
  if (!csvInfo || enc === csvInfo.enc) return;
  shell.guard(async () => {
    const d = await own.sheetText(enc);
    if (!d) return;
    const s = sheet(),
      headerOn = s.headerOn,
      p = parseDelimited(d.text, csvInfo.d);
    csvInfo = { ...csvInfo, enc: d.enc, bom: d.bom, eol: lineEndOf(d.text), finalEol: /[\r\n]$/.test(d.text) };
    s.rows = p.rows;
    s.raw = p.raw;
    s.headerOn = headerOn;
    s.view = null;
    s.widths = {};
    s.autoW = {};
    autoWidths(s);
    cache = new Map();
    history = [{}];
    hAt = 0;
    savedAt = 0;
    layout();
    shell.changed();
    renderPanels();
    if (!reduce) rowsEl.animate([{ opacity: 0 }, { opacity: 1 }], MOVE);
  });
}
function syncPads() {
  root.style.setProperty('--pad-r', (panelOn() ? 288 : 0) + 'px');
  root.style.setProperty('--gut', stage.offsetWidth - stage.clientWidth + 'px');
}
// a panel's button is the family's; what goes in it is drawn as it opens
filterBtn.addEventListener('click', () => {
  if (filterSide.classList.contains('on')) closeFind();
  renderPanels();
});
infoBtn.addEventListener('click', () => {
  if (infoSide.classList.contains('on')) closeFind();
  renderPanels();
});
new MutationObserver(syncPads).observe(filterSide, { attributes: true, attributeFilter: ['class'] });
new MutationObserver(syncPads).observe(infoSide, { attributes: true, attributeFilter: ['class'] });
// new comments are signed with the name of the person signed in to the computer, unless one was typed in the panel
own
  .commentAuthor()
  .then((name) => {
    if (typeof name === 'string' && name.trim()) hooks.userName = name.trim();
  })
  .catch(() => {});
// the side panels, the link and list card, the objects over the sheet (panels/*.js)
initPanels({
  shell,
  stage,
  grid,
  gridEl,
  sheet: () => sheet(),
  book: () => book,
  at: () => at,
  opened: () => opened,
  readOnly: () => readOnly,
  refuse: () => refuse(),
  sel: () => sel,
  box: () => box(),
  select: (r, c, r2, c2, glide) => select(r, c, r2, c2, glide),
  fileRow: (d) => fileRow(d),
  dataRows: (s) => dataRows(s),
  frozenRows: (s) => frozenRows(s),
  findHeader: () => findHeader(),
  colCount: (s) => colCount(s),
  text: (s, r, c) => shownText(textOf(s, r, c)),
  value: (s, r, c) => valueOf(s, r, c),
  pushHist: (entry) => pushHist(entry),
  afterChange: (full) => afterChange(full),
  renderPanels: () => renderPanels(),
  layout: () => layout(),
  switchSheet: (i) => switchSheet(i),
  drawTabs: () => drawTabs(),
  makeSheet: (name, rows) => makeSheet(name, rows),
  syncPads: () => syncPads(),
  say: (t) => shell.say(t),
  filterSide,
  filterBtn,
  infoSide,
  infoBtn,
  editing: () => ed.active(),
  readRef: (ref) => readRef(ref),
  followLink: (link, r, c) => followLink(link, r, c),
});

// ---------- sheets: the family's sliding capsule, next to the file's name ----------
let tabBtns = [];
// a hidden sheet has no tab (it stays in the workbook); a sheet with a tab colour shows it as a dot before its name
function drawTabs() {
  [...tabSeg.querySelectorAll('.sg')].forEach((b) => b.remove());
  tabSeg.hidden = book.filter((s) => !s.hidden).length < 2;
  tabBtns = book.map((s, i) => {
    if (s.hidden) return null;
    const b = el('button', 'sg dyn');
    if (s.tab) {
      const dot = el('i', 'tc');
      dot.style.setProperty('--c', s.tab);
      b.appendChild(dot);
    }
    b.appendChild(document.createTextNode(s.name));
    b.type = 'button';
    b.id = 'tab-' + i;
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', () => {
      sound();
      switchSheet(i);
    });
    tabSeg.appendChild(b);
    return b;
  });
  placeTabs();
}
function placeTabs() {
  tabBtns.forEach((b, i) => b && b.setAttribute('aria-pressed', String(i === at)));
  const on = tabBtns[at];
  if (on && !tabSeg.hidden) {
    tabPill.style.transform = `translateX(${on.offsetLeft}px)`;
    tabPill.style.width = on.offsetWidth + 'px';
    // the sheet shown stays in view when the row is scrolled
    const l = on.offsetLeft - 3,
      r = on.offsetLeft + on.offsetWidth + 3;
    if (l < tabSeg.scrollLeft) tabSeg.scrollLeft = l;
    else if (r > tabSeg.scrollLeft + tabSeg.clientWidth) tabSeg.scrollLeft = r - tabSeg.clientWidth;
  }
}
/** Shows hidden sheet i again (its tab comes back) and goes to it, as one step to undo. */
function unhideSheet(i) {
  const s = book[i];
  if (!s || !s.hidden) return;
  if (readOnly) {
    refuse();
    return;
  }
  const was = s.hidden;
  const show = (on) => {
    if (on) delete s.hidden;
    else s.hidden = was;
    touch(s, 'hidden');
    drawTabs();
  };
  show(true);
  pushHist({ layer: { undo: () => show(false), redo: () => show(true) } });
  switchSheet(i);
}
// `keep`: a formula being typed stays open (its reference to the other sheet is being pointed at)
function switchSheet(i, keep = false) {
  if (i === at) return;
  if (!keep && ed.active()) {
    if (ed.pointSheet(i)) return;
    ed.finish(true);
  }
  at = i;
  sel = sheet().sel;
  stage.scrollTop = 0;
  stage.scrollLeft = 0;
  placeTabs();
  closeFindHits();
  layout();
  renderPanels();
  if (!reduce) gridEl.animate([{ opacity: 0 }, { opacity: 1 }], MOVE);
}

// ---------- find and replace: a glass box over the table ----------
const findBox = el('div', 'cfind');
findBox.setAttribute('role', 'search');
findBox.id = 'findBox';
const fWrap = (id, ph) => {
  const w = el('span', 'fi'),
    i = document.createElement('input');
  i.type = 'text';
  i.id = id;
  i.dataset.ph = ph;
  i.spellcheck = false;
  i.autocomplete = 'off';
  w.appendChild(i);
  inkfall(i);
  return { w, i };
};
const fq = fWrap('findText', '查找'),
  fr = fWrap('replaceText', '替换为'),
  findCount = el('span', 'f-count dyn');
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
    run(b);
  });
  return b;
};
const fMore = fBtn('findMore', 'next', '替换', (b) => {
  const on = findBox.classList.toggle('rep');
  b.setAttribute('aria-pressed', String(on));
  if (on) fr.i.focus();
});
fMore.classList.add('f-more');
fMore.setAttribute('aria-pressed', 'false');
const fRow = el('div', 'f-row'),
  fRep = el('div', 'f-row f-rep'),
  fRepBox = el('div', 'f-repbox');
const oneBtn = el('button', 'btn soft f-t', '替换'),
  allBtn = el('button', 'btn soft f-t', '全部替换');
oneBtn.type = allBtn.type = 'button';
oneBtn.id = 'replaceOne';
allBtn.id = 'replaceAll';
[oneBtn, allBtn].forEach((b) => b.addEventListener('mousedown', (e) => e.preventDefault()));
fRow.append(
  fMore,
  fq.w,
  findCount,
  fBtn('findPrev', 'up', '上一个', () => stepFind(-1)),
  fBtn('findNext', 'down', '下一个', () => stepFind(1)),
  fBtn('findClose', 'close', '关闭', () => closeFind())
);
fRep.append(fr.w, oneBtn, allBtn);
fRepBox.appendChild(fRep);
findBox.append(fRow, fRepBox);
shell.place(findBox);
shell.translates(findBox);
let hits = [],
  hitAt = -1;
const closeFindHits = () => {
  hits = [];
  hitAt = -1;
  findCount.textContent = '';
};
function runFind() {
  const q = fq.i.value.trim().toLowerCase(),
    s = sheet();
  hits = [];
  hitAt = -1;
  if (q && s) {
    const total = hdr() + dataRows(s).length;
    for (let d = 0; d < total; d++) {
      const r = fileRow(d),
        row = s.rows[r];
      if (!row) continue;
      for (let c = 0; c < row.length; c++)
        if (
          shownText(textOf(s, r, c))
            .toLowerCase()
            .includes(q)
        )
          hits.push([d, c]);
    }
    if (hits.length) {
      const i = hits.findIndex(([d, c]) => d > sel.r || (d === sel.r && c >= sel.c));
      hitAt = i >= 0 ? i : 0;
      select(hits[hitAt][0], hits[hitAt][1]);
    }
  }
  findCount.textContent = !q ? '' : hits.length ? `${hitAt + 1}/${hits.length}` : T('无匹配结果');
  findBox.classList.toggle('none', !!q && !hits.length);
}
function stepFind(k) {
  if (!hits.length) return;
  hitAt = (hitAt + k + hits.length) % hits.length;
  select(hits[hitAt][0], hits[hitAt][1]);
  findCount.textContent = `${hitAt + 1}/${hits.length}`;
}
function openFind() {
  if (!opened) return;
  shell.closeAll();
  findBox.classList.add('on');
  findBtn.setAttribute('aria-pressed', 'true');
  setTimeout(() => {
    fq.i.focus();
    fq.i.select();
  }, 30);
}
function closeFind() {
  if (!findBox.classList.contains('on')) return false;
  findBox.classList.remove('on', 'rep', 'none');
  fMore.setAttribute('aria-pressed', 'false');
  findBtn.setAttribute('aria-pressed', 'false');
  fq.i.value = '';
  closeFindHits();
  fq.i.blur();
  stage.focus({ preventScroll: true });
  return true;
}
const swap = (t, q, to) => t.replace(new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), () => to);
// Find matches what a cell shows; replace rewrites what the cell holds. The two are the same text except in a formula,
// which shows its result (=A1*2 shows 10, and swapping "1" in its source would make =A2*2), and in a formatted number
// (1,234 holds 1234). So only a cell that holds the matched text itself is rewritten, and never a formula.
const swappable = (old, q) =>
  !(old && typeof old === 'object' && old.f != null) && sourceOf(old).toLowerCase().includes(q.toLowerCase());
oneBtn.addEventListener('click', () => {
  sound();
  const h = hits[hitAt];
  if (!h) return;
  if (readOnly) {
    refuse();
    return;
  }
  const s = sheet(),
    q = fq.i.value.trim(),
    r = fileRow(h[0]),
    old = cellRaw(s, r, h[1]);
  // a match that can't be rewritten is passed over
  if (!swappable(old, q)) {
    stepFind(1);
    return;
  }
  applyCells([{ s: at, r, c: h[1], old, now: fromTyped(swap(sourceOf(old), q, fr.i.value), old) }]);
  runFind();
});
allBtn.addEventListener('click', () => {
  sound();
  const q = fq.i.value.trim();
  if (!hits.length) return;
  if (readOnly) {
    refuse();
    return;
  }
  const s = sheet(),
    list = hits
      .map(([d, c]) => {
        const r = fileRow(d),
          old = cellRaw(s, r, c);
        return swappable(old, q) ? { s: at, r, c, old, now: fromTyped(swap(sourceOf(old), q, fr.i.value), old) } : null;
      })
      .filter((x) => x && sourceOf(x.old) !== sourceOf(x.now));
  if (list.length) applyCells(list);
  runFind();
});
fq.i.addEventListener('input', () => {
  clearTimeout(runFind.t);
  runFind.t = setTimeout(runFind, 120);
});
[fq.i, fr.i].forEach((i) =>
  i.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      stepFind(e.shiftKey ? -1 : 1);
    } else if (e.key === 'Escape') closeFind();
  })
);
findBtn.addEventListener('click', () => {
  sound();
  if (!closeFind()) openFind();
});
// opening the family's card or settings closes find
['settings', 'saveAs'].forEach((id) => document.getElementById(id).addEventListener('click', closeFind));

// ---------- save as: the family's card with this tool's rows ----------
let encKey = 'utf-8',
  keepView = false,
  // the open workbook's password (null: none), and the card's lock, which starts from it
  filePassword = null;
const pass = { on: false, value: '' };
const anyFormula = () => sheet().rows.some((r) => r && r.some((x) => x && typeof x === 'object' && x.f != null));
function saveNote(fmt) {
  const cut = book.find((s) => s.cut);
  if (cut) return T('仅保存已载入的前 {n} 行，原文件保持不变。', { n: num(cut.rows.length) });
  const fake = FAKE.includes(kind) && !/\.xlsx$/i.test((shell.doc && shell.doc.path) || '');
  if (fmt === 'xlsx') return readOnly || fake ? '可编辑的新文档，原文件不变。' : '';
  if (book.length > 1) return '仅导出当前工作表；公式将转为静态计算结果。';
  if (anyFormula()) return '单元格公式将转为静态计算结果。';
  return '';
}
const textOrigin = () => origin === 'csv' || origin === 'tsv';
const encodings = () => {
  const own_ =
    csvInfo && !['utf-8', 'gbk'].includes(csvInfo.enc)
      ? [
          [
            csvInfo.enc,
            csvInfo.enc === 'big5' ? 'Big5' : csvInfo.enc === 'shift_jis' ? 'SJIS' : csvInfo.enc.toUpperCase(),
          ],
        ]
      : [];
  return [['utf-8', 'UTF-8'], ['gbk', 'GBK'], ...own_];
};
function saveRows(rows, fmt, again) {
  if (fmt !== 'xlsx') {
    const box_ = el('div'),
      seg = el('div', 'seg'),
      pl = el('i', 'pl');
    seg.appendChild(pl);
    const btns = encodings().map(([k, t]) => {
      const b = el('button', 'sg', t);
      b.type = 'button';
      b.id = 'out-' + k;
      b.setAttribute('aria-pressed', String(k === encKey));
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => {
        sound();
        encKey = k;
        btns.forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
        place();
        again();
      });
      seg.appendChild(b);
      return b;
    });
    const place = () => {
      const on = btns.find((b) => b.getAttribute('aria-pressed') === 'true') || btns[0];
      pl.style.transform = `translateX(${on.offsetLeft}px)`;
      pl.style.width = on.offsetWidth + 'px';
    };
    box_.append(el('span', 'side-label', T('字符编码')), seg);
    rows.appendChild(box_);
    pl.style.transition = 'none';
    requestAnimationFrame(() => {
      place();
      void pl.offsetWidth;
      pl.style.transition = '';
    });
  }
  if (hasView()) {
    const t = el('button', 'row compact');
    t.type = 'button';
    t.id = 'keepView';
    t.setAttribute('role', 'switch');
    t.setAttribute('aria-checked', String(keepView));
    t.innerHTML = '<span class="row-t"><b></b></span><i class="tog"></i>';
    t.querySelector('b').textContent = T('仅导出当前筛选与排序后的可见数据');
    t.addEventListener('mousedown', (e) => e.preventDefault());
    t.addEventListener('click', () => {
      sound();
      keepView = !keepView;
      t.setAttribute('aria-checked', String(keepView));
      again();
    });
    rows.appendChild(t);
  }
}
// the card opens on the file's own encoding and password, and the view is saved as it is only when asked
document.getElementById('saveAs').addEventListener('click', resetCard, true);
fileBtn.addEventListener('click', resetCard, true);
function resetCard() {
  encKey = csvInfo ? csvInfo.enc : 'utf-8';
  if (!encodings().some(([k]) => k === encKey)) encKey = 'utf-8';
  keepView = false;
  pass.on = !!filePassword;
  pass.value = filePassword || '';
}
// when the card closes, the keys belong to the table again (the card keeps its keys to itself)
const dlgEl = document.querySelector('.dlg');
new MutationObserver(() => {
  if (!dlgEl.classList.contains('on') && dlgEl.contains(document.activeElement) && opened)
    stage.focus({ preventScroll: true });
}).observe(dlgEl, { attributes: true, attributeFilter: ['class'] });
const exporting = () => keepView && hasView();
// a text table's rows for a file: the cells' own words, a result for a formula
function outputRows(fmt) {
  const s = sheet(),
    list = exporting() ? [...(s.headerOn ? [0] : []), ...dataRows(s)] : s.rows.map((_, r) => r),
    n = colCount(s);
  const keepShape = textOrigin() && !exporting();
  return list.map((r) => {
    const row = s.rows[r] || [],
      out = [],
      len = keepShape ? row.length : n;
    for (let c = 0; c < len; c++) {
      const x = row[c];
      out.push(typeof x === 'string' ? x : x == null ? '' : fileText(s, r, c));
    }
    void fmt;
    return out;
  });
}
function textFor(fmt) {
  const d = fmt === 'tsv' ? '\t' : csvInfo && csvInfo.d !== '\t' ? csvInfo.d : ',';
  // rows of the file it came from go back as they were written: same delimiter, same table, nothing filtered
  const sameTable = textOrigin() && !exporting() && csvInfo && d === csvInfo.d && at === 0;
  const eol = csvInfo ? csvInfo.eol : '\r\n';
  return writeDelimited(outputRows(fmt), d, eol, sameTable ? sheet().raw : null, csvInfo ? csvInfo.finalEol : true);
}
const bomFor = () => (csvInfo && encKey === csvInfo.enc ? csvInfo.bom : encKey === 'utf-8' && !csvInfo);
// a formula's result for the file, or its error
const valueForFile = (s, r, c) => valueOf(s, r, c);
function exportBook() {
  const s = sheet(),
    rowsOut = [...(s.headerOn ? [0] : []), ...dataRows(s)].map((r) =>
      (s.rows[r] || []).map((x, c) => (x && typeof x === 'object' && x.f != null ? fileText(s, r, c) : x))
    );
  return [{ name: s.name, rows: rowsOut, widths: s.widths }];
}
async function estimate(fmt) {
  if (fmt === 'xlsx')
    return pkg && !exporting()
      ? fileSize
      : Math.max(
          4096,
          book.reduce((a, s) => a + s.rows.length * colCount(s) * 9, 0)
        );
  const t = textFor(fmt);
  return t.length > 4e6 ? t.length * 1.4 : new TextEncoder().encode(t).length;
}
async function saveTo(path, fmt) {
  const exp = exporting();
  let r;
  if (fmt === 'xlsx') {
    const fresh = exp || !pkg,
      // opened only for looking, and not from a text table: nobody has typed in it, and its numbers are not strings
      from = { words: readOnly && kind !== 'csv' && kind !== 'tsv' },
      p = exp
        ? freshXlsx(exportBook(), () => '', [], from)
        : pkg
          ? patchXlsx(book, pkg, valueForFile)
          : freshXlsx(book, valueForFile, nameList, from);
    r = await own.saveXlsx(path, p.parts, p.remove, fresh, exp, passwordFor(pass), p.media);
  } else r = await own.saveText(path, textFor(fmt), encKey, bomFor(), exp);
  if (r.status !== 'saved' || !exp) {
    if (r.status === 'saved')
      lastSave = { fmt, enc: encKey, bom: bomFor(), password: fmt === 'xlsx' ? passwordFor(pass) : null };
    return r;
  }
  // the filtered and sorted copy isn't the file: the page stays on what's open
  return { ...r, exported: true };
}
let lastSave = null;
// What was only looked at is now a workbook to edit, where someone's "1.20" is a number: the strings of the file it came
// from that look like one get the text format, as Excel gives them, so they stay text in every save after this
function wordsAsText() {
  for (const s of book)
    s.rows.forEach((row, r) => {
      for (const c in row)
        if (typeof row[c] === 'string' && looksNumber(row[c]))
          ((s.sty || (s.sty = []))[r] || (s.sty[r] = []))[c] = withStyle(book, styleIdAt(book, s, r, +c), {
            numFmt: '@',
          });
    });
}
function afterSave(r, fmt) {
  if (r.exported) return;
  const was = kind;
  savedAt = hAt;
  kind = fmt;
  fileSize = r.size || fileSize;
  if (lastSave) filePassword = lastSave.password;
  if (fmt !== 'xlsx' && lastSave)
    csvInfo = {
      ...(csvInfo || { d: fmt === 'tsv' ? '\t' : ',', eol: '\r\n', finalEol: true }),
      enc: lastSave.enc,
      bom: lastSave.bom,
      d: fmt === 'tsv' ? '\t' : csvInfo && csvInfo.d !== '\t' ? csvInfo.d : ',',
    };
  if (readOnly) {
    if (kind === 'xlsx' && was !== 'csv' && was !== 'tsv') wordsAsText();
    readOnly = false;
    showReadOnly(false);
  }
  // what was saved is what was shown: a cut table is whole in its new file
  book.forEach((s) => {
    delete s.cut;
  });
  bigView = false;
  files.saved();
  renderPanels();
  syncDock();
}

// ---------- opening: the Rust side looks at the file, the page reads it ----------
// a new workbook has no file yet: it opens through the same door, under a path of its own
const NEW = '\u0000new';
let pendingNames = [],
  openedNow = null;
async function openPath(path) {
  if (path.startsWith(NEW))
    return pending && pending.path === NEW
      ? { status: 'ok', path: '', dir: '', name: path.slice(NEW.length), size: 0, kind: 'new' }
      : { status: 'abandoned' };
  pendingNames = [];
  // a workbook with a password asks for it (a job takes the command's), until it opens or the question is cancelled
  const r = await openWithPassword((password) => own.openFile(path, password), '此表格受密码保护');
  // a job says why in words of its own: encrypted some other way (a certificate, an unknown cipher), never opened
  if (jobNow && r.status === 'locked')
    throw new JobError('unsupported', "DotAny Sheets can't open workbooks encrypted this way");
  if (r.status !== 'ok') return r;
  try {
    let sheets,
      info = null,
      ex = null,
      p = null,
      nm = {},
      big = null,
      cut = 0;
    if (r.kind === 'xlsx' || r.kind === 'xlsm') {
      system.parens = lang === 'en';
      const got = readXlsx(new Uint8Array(await own.sheetBytes()));
      // each sheet's layers (styles, heights, merged cells, frozen panes, links, notes, objects…) come along, and the
      // workbook's styles stay on the list of sheets (book.styles), where style.js looks for them
      sheets = got.sheets.map((s) => adoptLayers(makeSheet(s.name, s.rows, s.widths, s.x), s));
      if (got.styles) sheets.styles = got.styles;
      if (got.dxfs) sheets.dxfs = got.dxfs;
      ex = got.extras;
      p = got.pkg;
      nm = got.names;
    } else if (MODELLED.includes(r.kind)) {
      epoch.base = 25569;
      const m = await own.sheetModel();
      // a table's or a database's first row is its field names (`header`); a database's large table is cut (`cut`: the
      // rows it has, sqlite.rs) and one with no tables opens as an empty sheet
      sheets = m.sheets.map((s) =>
        adoptLayers(
          Object.assign(
            makeSheet(
              s.name,
              s.rows.map((row) => row.map((x) => (x == null ? '' : x))),
              s.widths
            ),
            s.header ? { headerOn: true } : {},
            s.cut ? { cut: s.cut } : {}
          ),
          s
        )
      );
      if (m.styles) sheets.styles = m.styles;
      if (!sheets.length) sheets = [makeSheet(T('工作表 1'), [])];
      // ODS's defined names, already in this page's notation; they go into a workbook saved from it
      nm = Object.fromEntries((m.names || []).map(([n, ref]) => [n.toUpperCase(), ref]));
      pendingNames = m.names || [];
    } else {
      epoch.base = 25569;
      const d = await own.sheetText(null);
      const delim = r.kind === 'tsv' ? '\t' : sniffDelimiter(d.text, r.name),
        parsed = parseDelimited(d.text, delim);
      // more rows than a window scrolls and works out at ease: asked first, only for looking or its first rows
      if (!jobNow && parsed.rows.length > BIG) {
        big = await files.bigAsk(r.name, parsed.rows.length);
        if (big === 'cut') {
          cut = parsed.rows.length - 1;
          parsed.rows.length = BIG;
          if (parsed.raw) parsed.raw.length = BIG;
        }
      }
      sheets = [makeSheet(r.name.replace(/\.[^.]+$/, ''), parsed.rows, {}, null, parsed.raw)];
      if (cut) sheets[0].cut = cut;
      info = { enc: d.enc, d: delim, eol: lineEndOf(d.text), bom: d.bom, finalEol: /[\r\n]$/.test(d.text) };
    }
    pending = {
      path: r.path,
      sheets,
      info,
      ex,
      pkg: p,
      names: nm,
      kind: r.kind,
      readonly: r.readonly || big === 'all',
      big,
      size: r.size,
      password: r.password,
    };
    return r;
  } catch {
    own.sheetFailed();
    return { status: 'damaged' };
  }
}
function holdPending(r) {
  const p = pending;
  pending = null;
  files.closed(false);
  bigView = p.big === 'all';
  hold(p.sheets, p.size, p.kind, p.info, p.ex, p.pkg, p.names, p.readonly);
  filePassword = p.password || null;
  openedNow = own.sheetOpened(r.path);
  files.opened(r);
}
function hold(sheets, size, k, info, ex, p, nm, ro) {
  closeFind();
  shell.closePop();
  ed.reset();
  plainKept = false;
  book = sheets;
  at = 0;
  fileSize = size;
  kind = k;
  origin = k;
  csvInfo = info;
  extras = ex;
  pkg = p;
  names = nm || {};
  nameList = pendingNames;
  pendingNames = [];
  readOnly = !!ro;
  opened = true;
  cache = new Map();
  treeCache.clear();
  history = [{}];
  hAt = 0;
  savedAt = 0;
  moveSeq = 0;
  book.forEach((s) => {
    const top = frozenRows(s);
    s.sel = { r: top, c: 0, r2: top, c2: 0 };
  });
  // a workbook opens on its first sheet that isn't hidden
  at = Math.max(
    0,
    book.findIndex((s) => !s.hidden)
  );
  sel = sheet().sel;
  book.forEach(autoWidths);
  stage.scrollTop = 0;
  stage.scrollLeft = 0;
  drawTabs();
  syncPads();
  layout();
  shell.changed();
  showReadOnly(readOnly);
  stage.focus({ preventScroll: true });
  if (!reduce) gridEl.animate([{ opacity: 0 }, { opacity: 1 }], MOVE);
}
function closeBook() {
  files.closed(false);
  asideOf = null;
  bigView = false;
  ed.reset();
  opened = false;
  filePassword = null;
  book = [];
  pending = null;
  pkg = null;
  csvInfo = null;
  extras = null;
  readOnly = false;
  closeFind();
  shell.closePop();
  showReadOnly(false);
  tabSeg.hidden = true;
  rowsEl.textContent = '';
  frozenEl.textContent = '';
  grid.invalidate();
  root.classList.remove('many', 'plain-cell', 'viewing', 'has-frozen');
}
// New Spreadsheet: the family's second button, its menu item and {Mod+N} (the family asks about unsaved work first).
// Started from DotAny's New with a format (--new=csv, --new=tsv), the new table is a text table of that format from
// the start: named so, and Save As offers that format first. Anything else is a workbook.
async function makeBook(asked) {
  const fmt = typeof asked === 'string' ? asked.toLowerCase() : '',
    text = fmt === 'csv' || fmt === 'tsv';
  await own.sheetNew();
  pending = {
    path: NEW,
    sheets: [makeSheet(T('工作表 1'), [])],
    // a new text table is written the way a workbook saved as CSV is: UTF-8 with a byte-order mark, CRLF lines
    info: text ? { enc: 'utf-8', d: fmt === 'tsv' ? '\t' : ',', eol: '\r\n', bom: true, finalEol: true } : null,
    ex: null,
    pkg: null,
    names: {},
    kind: text ? fmt : 'new',
    readonly: false,
    size: 0,
  };
  await shell.openPath(NEW + T('未命名') + '.' + (text ? fmt : 'xlsx'));
}
const newBook = () => shell.guard(makeBook);
// ---------- keys ----------
function keys(e) {
  const mod = modKey(e),
    k = e.key,
    // the field parked over the selected cell (editor.js) isn't typing yet: the grid's keys apply
    typing = /INPUT|TEXTAREA/.test(document.activeElement.tagName) && !ed.parked();
  if (!opened || e.isComposing || e.keyCode === 229) return;
  if (mod && k.toLowerCase() === 'f') {
    e.preventDefault();
    openFind();
    return;
  }
  if (k === 'Escape' && !typing) {
    if (closeFind()) return;
    if (!isOne()) select(sel.r, sel.c);
    return;
  }
  if (
    typing
    || document.querySelector('.ask-wrap.on')
    || document.querySelector('.dlg.on')
    || document.querySelector('.set.on')
  )
    return;
  // the format bar's: Ctrl+B, I, U, 5, Ctrl+1, Ctrl+9, Shift+F2
  if (fmt.keys(e, mod)) return;
  // Ctrl+; today, Ctrl+Shift+; the time
  if (ed.stampCell(e)) return;
  // F4, Ctrl+PgUp/PgDn, Ctrl+Alt+V, Ctrl+Shift+V (handling.js)
  if (hd.keys(e)) return;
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
  if (mod && k.toLowerCase() === 'a') {
    e.preventDefault();
    select(0, 0, displayCount() - 1, shownCols(sheet()) - 1, true, false);
    return;
  }
  if (k === ' ' && (mod || e.shiftKey)) {
    e.preventDefault();
    const b = box();
    if (e.shiftKey && !mod) select(b.r1, 0, b.r2, shownCols(sheet()) - 1, true, false);
    else select(0, b.c1, displayCount() - 1, b.c2, true, false);
    return;
  }
  if (mod && k.toLowerCase() === 'd') {
    e.preventDefault();
    fillShort(true);
    return;
  }
  if (mod && k.toLowerCase() === 'r') {
    e.preventDefault();
    fillShort(false);
    return;
  }
  if (e.altKey && (k === '=' || e.code === 'Equal')) {
    e.preventDefault();
    autoSum();
    return;
  }
  const dr = k === 'ArrowDown' ? 1 : k === 'ArrowUp' ? -1 : k === 'Enter' ? (e.shiftKey ? -1 : 1) : 0,
    dc = k === 'ArrowRight' ? 1 : k === 'ArrowLeft' ? -1 : k === 'Tab' ? (e.shiftKey ? -1 : 1) : 0;
  if (mod && (dr || dc) && k !== 'Enter' && k !== 'Tab') {
    e.preventDefault();
    const from = e.shiftKey ? [sel.r2, sel.c2] : [sel.r, sel.c],
      to = edgeFrom(from[0], from[1], dr, dc);
    if (e.shiftKey) select(sel.r, sel.c, to[0], to[1]);
    else select(to[0], to[1]);
    return;
  }
  if (dr || dc) {
    e.preventDefault();
    if (e.shiftKey && !['Enter', 'Tab'].includes(k)) select(sel.r, sel.c, sel.r2 + dr, sel.c2 + dc);
    else select(sel.r + dr, sel.c + dc);
    return;
  }
  if (k === 'PageDown' || k === 'PageUp') {
    e.preventDefault();
    const n = Math.floor(stage.clientHeight / RH) - 4;
    select(sel.r + (k === 'PageDown' ? n : -n), sel.c);
    return;
  }
  if (k === 'Home') {
    e.preventDefault();
    select(mod ? 0 : sel.r, 0);
    return;
  }
  if (k === 'End') {
    e.preventDefault();
    select(mod ? displayCount() - 1 : sel.r, colCount(sheet()) - 1);
    return;
  }
  if (k === 'Delete' || k === 'Backspace') {
    e.preventDefault();
    clearCells();
    return;
  }
  if (k === 'F2') {
    e.preventDefault();
    startEdit();
    return;
  }
  // (⌃ and a letter is the Mac's own, not a letter typed; on Windows Ctrl is the shortcut key and already out)
  if (k.length === 1 && !mod && !e.ctrlKey && !e.altKey) {
    // the parked field takes the key itself and the edit starts with it, so an input method's words come in too
    if (ed.parked()) return;
    e.preventDefault();
    startEdit(k);
  }
}

// ---------- the handling of cells: menus, clipboard, rows and cells in and out, fill, F4 (handling.js) ----------
hd = createHandling({
  shell,
  grid,
  stage,
  bodyEl,
  frozenEl,
  frameEl,
  handle,
  statsEl,
  refEl,
  tabSeg,
  opened: () => opened,
  readOnly: () => readOnly,
  refuse,
  isBook,
  book: () => book,
  at: () => at,
  sheet,
  sel: () => sel,
  box,
  isOne,
  select,
  fileRow,
  displayCount,
  shownCols,
  colCount,
  hdr,
  findHeader,
  hasView,
  cellRaw,
  valueOf,
  fileText,
  fromTyped,
  setCell,
  setSty,
  applyCells,
  pushHist,
  structuralAll,
  afterChange,
  histAt: () => hAt,
  noteMove,
  moveAllFormulas,
  clearCells,
  switchSheet,
  drawTabs,
  unhideSheet,
  fitColumn,
  typingNow,
  plain,
  hit,
});

// ---------- language ----------
shell.onLang(() => {
  fq.i.placeholder = T(fq.i.dataset.ph);
  fr.i.placeholder = T(fr.i.dataset.ph);
  // a new workbook not saved yet: its sheet keeps the name the program gave it in the language on screen (the family
  // renames the file itself), unless a formula already uses that name
  const s0 = opened && shell.doc && !shell.doc.path && book.length === 1 ? book[0] : null;
  if (
    s0
    && /^(工作表 1|Sheet 1)$/.test(s0.name)
    && s0.name !== T('工作表 1')
    && !s0.rows.some((r) => r && r.some((x) => x && typeof x === 'object' && x.f != null && x.f.includes(s0.name)))
  )
    s0.name = T('工作表 1');
  if (opened) {
    paint(true);
    syncDock();
    renderPanels();
    placeTabs();
  }
});
if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => placeTabs());

// ---------- the dotany command's jobs (@dotany/web/job.js) ----------
// `jobNow`: the job this program was started on. Its edit is the window's own: cells set as typing sets them
// (applyCells), rows ordered by the window's sort (dataRows), the file written by its save (saveTo), in the format it
// was opened in. A file the window only views can't be edited, and is said so.
let jobNow = null;
const jobFileName = () =>
  String(jobNow?.file || '')
    .split(/[\\/]/)
    .pop();
// args.sheet: a workbook's sheet by its name (any case); none is the first. A text table has the one
function jobSheet(name) {
  if (name == null || name === '' || !isBook()) return switchSheet(0);
  const i = book.findIndex((b) => b.name.toLowerCase() === String(name).toLowerCase());
  if (i < 0)
    throw new JobError(
      'unsupported',
      `There's no sheet “${name}”. The sheets are ${book.map((b) => b.name).join(', ')}`
    );
  switchSheet(i);
}
// a save: the card as it opens (the file's own encoding, the whole table), then the options a job may give, and the
// sheet a text table is made from
function jobPrepare(job) {
  const o = (job.args && job.args.options) || {};
  resetCard();
  const asked = typeof o.encoding === 'string' ? o.encoding.toLowerCase() : '',
    enc = encodings().find(([k, t]) => k === asked || t.toLowerCase() === asked);
  if (enc) encKey = enc[0];
  jobSheet(job.args && job.args.sheet);
}
function jobSet(cells) {
  const s = sheet(),
    last = new Map();
  // a cell named twice takes the later value
  for (const x of cells) last.set(x.r + ':' + x.c, x);
  const list = [];
  for (const x of last.values()) {
    const old = cellRaw(s, x.r, x.c);
    if (x.text === sourceOf(old)) continue;
    list.push({ s: at, r: x.r, c: x.c, old: old === undefined ? '' : old, now: fromTyped(x.text, old, true) });
  }
  if (list.length) applyCells(list);
  return list.length;
}
// a sort of the block of rows under the header: the window's order (dataRows) made the file's. Answers how many rows
// moved, or null when the column holds nothing to sort by
function jobSort(step) {
  const s = sheet(),
    header = step.header == null ? s.headerOn : step.header,
    [a, b] = blockOf(s.rows, header ? 1 : 0);
  let any = false;
  for (let r = a; r <= b && !any; r++) any = cellRaw(s, r, step.c) != null && cellRaw(s, r, step.c) !== '';
  if (!any) return null;
  const span = `rows ${a + 1}–${b + 1} of “${s.name}”`;
  // links and notes move with their rows (layers.js permuteRows); a merged block over several rows can't be split up
  const merged = (s.merges || []).some((m) => m.r2 > m.r && m.r <= b && m.r2 >= a);
  if (s.x)
    for (let r = a; r <= b; r++)
      if ((s.x.src[r] || []).some(boundFormula))
        throw new JobError(
          'unsupported',
          `DotAny Sheets can't sort rows that hold array formulas or data tables, and ${span} have some`
        );
  const was = { sort: s.sort, headerOn: s.headerOn, filters: s.filters };
  let order;
  try {
    Object.assign(s, { sort: { c: step.c, up: !step.descending }, headerOn: header, filters: {}, view: null });
    order = dataRows(s).filter((r) => r >= a && r <= b);
  } finally {
    Object.assign(s, was, { view: null });
  }
  if (order.every((r, i) => r === a + i)) return 0;
  if (
    merged
    && order.some(
      (r, i) =>
        r !== a + i
        && (s.merges || []).some((m) => m.r2 > m.r && ((r >= m.r && r <= m.r2) || (a + i >= m.r && a + i <= m.r2)))
    )
  )
    throw new JobError(
      'unsupported',
      `DotAny Sheets can't sort rows that cut through merged cells, and ${span} have some`
    );
  let moved = 0;
  structuralAll((t) => {
    moved = moveRows(t, a, order);
  });
  return moved;
}
// the results a workbook keeps beside its formulas, worked out again where an edit changed them, so a program that
// reads the file without calculating reads the right ones. Only a result the edit changed is written: one it didn't
// change keeps what the file holds, and so does a formula whose XML can't be written again from its text (an array
// formula). Excel works out every formula of a changed sheet when it opens it (fullCalcOnLoad)
function eachFormula(run) {
  book.forEach((s, i) => {
    if (s.x)
      s.rows.forEach((row, r) =>
        (row || []).forEach((x, c) => {
          const so = s.x.src[r] && s.x.src[r][c];
          if (x && typeof x === 'object' && x.f != null && so && !boundFormula(so))
            run(s, i + ':' + r + ':' + c, r, c, so);
        })
      );
  });
}
const resultOf = (s, r, c) => {
  try {
    return valueOf(s, r, c);
  } catch (e) {
    return e instanceof FormulaError ? e : undefined;
  }
};
function formulaResults() {
  const out = new Map();
  eachFormula((s, key, r, c) => out.set(key, resultOf(s, r, c)));
  return out;
}
function refreshResults(before) {
  cache = new Map();
  eachFormula((s, key, r, c, so) => {
    const now = resultOf(s, r, c);
    if (now === undefined || !before.has(key) || sameValue(before.get(key), now)) return;
    if (!sharedFormula(so)) s.x.src[r][c] = undefined;
    s.x.touched = true;
  });
}
async function editJob(job, kit) {
  const args = job.args || {};
  if (!args.name) throw new JobError('failed', 'no file name to write');
  if (readOnly) {
    const name = jobFileName(),
      ext = /\.([^.]+)$/.exec(name),
      what =
        kind === 'xlsm'
          ? 'workbooks with macros'
          : kind === 'sqlite'
            ? 'SQLite databases'
            : (ext ? ext[1] : kind).toUpperCase() + ' files';
    throw new JobError(
      'unsupported',
      `DotAny Sheets can't save changes to ${what}: convert it to XLSX first with dotany convert "${name}" --to xlsx, then edit the .xlsx file`
    );
  }
  let plan;
  try {
    plan = editPlan(args);
  } catch (e) {
    throw new JobError('unsupported', e.message);
  }
  jobSheet(args.sheet);
  const before = formulaResults(),
    done = {},
    notFound = [];
  const count = (op, n) => {
    if (n) done[op] = (done[op] || 0) + n;
  };
  for (const step of plan) {
    if (step.op === 'set') count('set', jobSet(step.cells));
    else {
      const n = jobSort(step);
      if (n == null) notFound.push(step.column);
      else count('sort', n);
    }
  }
  if (!Object.keys(done).length) return { saved: false, done: {}, notFound };
  refreshResults(before);
  resetCard();
  const r = await saveTo(kit.path(args.name), kind);
  if (r && r.status === 'failed' && r.kind === 'encoding')
    throw new JobError(
      'unsupported',
      `The new values have characters that this file's encoding (${encKey.toUpperCase()}) can't hold`
    );
  if (!r || r.status !== 'saved') throw new JobError('failed', (r && (r.detail || r.kind || r.status)) || '');
  return { saved: true, done, notFound };
}

// ---------- begin ----------
stage.tabIndex = -1;
fmt.initFmtBar({
  shell,
  grid,
  stage,
  bodyEl,
  frozenEl,
  lettersEl,
  RH,
  opened: () => opened,
  readOnly: () => readOnly,
  refuse,
  book: () => book,
  sheet,
  at: () => at,
  sel: () => sel,
  box,
  select,
  fileRow,
  displayCount,
  shownCols: () => shownCols(sheet()),
  hasView: () => hasView(),
  cellRaw: (r, c) => cellRaw(sheet(), r, c),
  valueAt: (r, c) => valueOf(sheet(), r, c),
  textAt: (r, c) => shownText(textOf(sheet(), r, c)),
  pushHist,
  applyCells,
  refresh: () => afterChange(),
  layout,
  setFreeze,
  typing: () => typingNow(),
  commit: () => commitTyping(),
  focus: () => stage.focus({ preventScroll: true }),
  printSheet,
});
// the grid's focus goes to the field parked over the selected cell, or to the one being typed in
stage.addEventListener('focus', () => ed.focusIn());
shell.test.sheets = {
  get book() {
    return book;
  },
  get sel() {
    return sel;
  },
  get at() {
    return at;
  },
  get kind() {
    return kind;
  },
  get origin() {
    return origin;
  },
  get readOnly() {
    return readOnly;
  },
  get csv() {
    return csvInfo;
  },
  get extras() {
    return extras;
  },
  textOf: (r, c, s = at) => shownText(textOf(book[s], r, c)),
  // a formula worked out here, not the result the file came with: { v } or { error } or { notOurs }
  compute(s, r, c) {
    const x = cellRaw(book[s], r, c);
    if (!x || x.f == null) return { constant: true };
    try {
      return {
        v: evaluate(parse(x.f), {
          read: (n, rr, cc) => {
            const t = n ? sheetNamed(n) : book[s];
            if (!t) throw new FormulaError('#REF!');
            return valueOf(t, rr, cc);
          },
          name: (n) => names[n.toUpperCase()] || null,
        }),
      };
    } catch (e) {
      return e instanceof NotSupported ? { notOurs: true } : { error: e.code || String(e) };
    }
  },
  view: () => dataRows(sheet()),
  select,
  switchSheet,
  insertRow,
  deleteRow,
  insertCol,
  deleteCol,
  fill,
  pasteText,
  undo,
  redo,
  clearView,
  newBook,
  setCell: (r, c, t) => {
    const s = sheet(),
      old = cellRaw(s, r, c);
    applyCells([{ s: at, r, c, old: old === undefined ? '' : old, now: fromTyped(t, old, true) }]);
  },
  sort: (c, up) => {
    sheet().sort = { c, up };
    viewChanged();
  },
  filter: (c, values) => {
    sheet().filters[c] = new Set(values);
    viewChanged();
  },
  textFor,
  editor: ed,
  // the grid's geometry and layers (grid/draw.js): grid.rowTop(d), grid.cellRect(d, c), grid.shown(r, c)…
  grid,
  setFreeze,
  unhide,
  unhideSheet,
  layout,
  get history() {
    return hAt;
  },
};
// with DOTANY_TEST set, shell.test.touch makes a change the way editing does (the first cell set to what it holds)
shell.test.touch = () => {
  if (!opened) return;
  const s = sheet(),
    old = cellRaw(s, 0, 0);
  applyCells([{ s: at, r: 0, c: 0, old: old === undefined ? '' : old, now: old === undefined ? '' : old }]);
};
shell.begin();
// started without a file: an unsaved new table from before is offered once the window is ready
(function emptyStart(n) {
  if (opened || root.dataset.ready === '1') {
    if (!opened && root.classList.contains('is-empty')) files.started();
    return;
  }
  if (n < 60) setTimeout(() => emptyStart(n + 1), 250);
})(0);
