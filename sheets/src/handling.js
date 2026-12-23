// The everyday handling of cells: the right-click menus of cells, row numbers, column letters and sheet tabs; the
// clipboard (plain text and an HTML table both ways, paste special); rows, columns and cells put in and taken out;
// more than one block selected with Ctrl; a block dragged by its border; the fill handle's series; F4 repeating the
// last action; Ctrl+PgUp/PgDn; the figures the dock shows for a selection.
// main.js lends what it owns through `h` (see createHandling) and calls the functions this returns.
import { el, icon, sound, store } from '@dotany/web/shared.js';
import { T } from '@dotany/web/i18n.js';
import { invoke } from '@dotany/web/backend.js';
import { modKey, keyLabel, os, platform } from '@dotany/web/keys.js';
import { inkfall } from '@dotany/web/inkfall-input.js';
import { hooks } from './hooks.js';
import { touch, shiftCellsDown, shiftCellsUp } from './layers.js';
import { moveRows } from './edit.js';
import { styleIdAt, styleAt, styleId } from './style.js';
import { colName, shiftFormula, clipboardText, parseClipboard } from './sheet.js';
import { readHtml, writeHtml, blockRefs } from './clip.js';
import { seriesOf } from './series.js';
import { changeRows, changeCols, renameSheet } from './restructure.js';
import { showNote } from './editor.js';
import { totalsRow } from './panels/model.js';

// Ctrl+plus and Ctrl+minus put cells in and take them out, as in Excel; the window's zoom (page-zoom.js) listens for
// Ctrl+= and Ctrl+- too. This listener is added when the module loads, before main.js starts the zoom, so with a table
// open the table has these keys (Ctrl+= without Shift, and the wheel, still zoom).
let early = null;
addEventListener('keydown', (e) => early && early(e), { capture: true });

const STATS = [
  ['sum', '求和', '求和'],
  ['avg', '平均值', '平均'],
  ['count', '计数', '计数'],
  ['ncount', '数值计数', '数值计数'],
  ['max', '最大值', '最大'],
  ['min', '最小值', '最小'],
];
const STATS_KEY = 'sheets-stats';
// a tab's colours: the family's named inks, as the colour menus list them
const TAB_COLOURS = [
  ['#B3261E', '朱砂红'],
  ['#1F4FA8', '群青蓝'],
  ['#2C6E49', '森林绿'],
  ['#75716B', '石墨灰'],
];
const BAD_NAME = /[\\/?*[\]:]/;

/**
 * h (lent by main.js): shell, grid, stage, bodyEl, frozenEl, frameEl, handle, statsEl, refEl, tabSeg; opened(),
 * readOnly(), refuse(), isBook(), book(), at(), sheet(), sel(), box(), isOne(), select(r, c, r2, c2, glide, follow),
 * fileRow(d), displayCount(), shownCols(s), colCount(s), hdr(), hasView(s), cellRaw(s, r, c), valueOf(s, r, c),
 * fileText(s, r, c), fromTyped(text, old), setCell(s, r, c, v), setSty(s, r, c, id), applyCells(list), pushHist(entry),
 * structuralAll(run), afterChange(), histAt(), noteMove(s, isRow, at, by), moveAllFormulas(name, isRow, at, by),
 * clearCells(), switchSheet(i), drawTabs(), unhideSheet(i), fitColumn(c), typingNow(), plain(n), hit(e).
 */
export function createHandling(h) {
  const { shell, grid } = h;
  const say = (t) => shell.say(t);
  const key = (r, c) => r + ',' + c;
  const span = (b) => ({ r1: b.r1, c1: b.c1, r2: b.r2, c2: b.c2 });
  const editable = () => {
    if (h.readOnly()) {
      h.refuse();
      return false;
    }
    return true;
  };

  // ---------- F4: the last action, again, on what is selected now ----------
  let last = null;
  const remember = (run) => {
    last = { run, at: h.histAt() };
  };
  function repeat() {
    // a step made since (formatting from the bar) is what F4 repeats then
    if (last && last.at === h.histAt()) {
      last.run();
      last.at = h.histAt();
    } else hooks.repeatFormat?.();
  }

  // ---------- menus: the family's menu, and a second one beside it for an item's submenu ----------
  const sub = el('div', 'pop');
  sub.id = 'pop2';
  sub.addEventListener('pointerdown', (e) => e.stopPropagation());
  document.body.appendChild(sub);
  let watched = null;
  const watcher = new MutationObserver(() => {
    if (watched && !watched.classList.contains('on')) hideSub();
  });
  function hideSub() {
    sub.classList.remove('on');
    if (watched) watched.querySelectorAll('.open').forEach((b) => b.classList.remove('open'));
  }
  function closeAll() {
    hideSub();
    shell.closePop();
  }
  document.addEventListener('pointerdown', (e) => {
    if (sub.classList.contains('on') && !sub.contains(e.target) && !(watched && watched.contains(e.target))) hideSub();
  });
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape' && sub.classList.contains('on')) {
        e.preventDefault();
        e.stopPropagation();
        hideSub();
      }
    },
    true
  );
  // one row of a menu: its words, the shortcut, a chevron for a submenu, a tick for a setting that stays open
  function addItem(box, it) {
    if (it.sep) {
      box.appendChild(el('i', 'pop-sep'));
      return;
    }
    const b = el('button');
    b.type = 'button';
    if (it.id) b.id = it.id;
    if (it.dot) {
      const d = el('i', 'sw');
      d.style.background = it.dot;
      b.appendChild(d);
    }
    b.appendChild(el('span', '', it.raw ? it.label : T(it.label)));
    if (it.k) b.appendChild(el('span', 'k', it.k));
    if (it.sub) {
      const m = el('span', 'more');
      m.innerHTML = icon('next');
      b.appendChild(m);
      b.dataset.sub = '';
    }
    if (it.checked != null) {
      const t = el('span', 'tick-r');
      t.innerHTML = icon('check');
      b.appendChild(t);
      b.setAttribute('aria-checked', String(!!it.checked));
    }
    if (it.pressed != null) b.setAttribute('aria-pressed', String(!!it.pressed));
    if (it.disabled) b.disabled = true;
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('mouseenter', () => {
      if (box === sub) return;
      if (it.sub) openSub(b, it.sub);
      else hideSub();
    });
    b.addEventListener('click', () => {
      if (it.sub) {
        openSub(b, it.sub);
        return;
      }
      sound();
      if (it.stay) {
        it.run(b);
        return;
      }
      closeAll();
      it.run();
    });
    box.appendChild(b);
  }
  // items: a list, or a function that fills the box itself
  function fill(box, items) {
    box.textContent = '';
    if (typeof items === 'function') items(box);
    else items.forEach((it) => addItem(box, it));
  }
  /** A menu at a point (x, y) or under an element. */
  function menu(items, where) {
    hideSub();
    const point = Array.isArray(where);
    shell.openPop(
      point ? { contains: () => false } : where,
      (box) => {
        fill(box, items);
        if (watched !== box) {
          watched = box;
          watcher.disconnect();
          watcher.observe(box, { attributes: true, attributeFilter: ['class'] });
        }
      },
      () => {},
      point ? { at: where } : {}
    );
  }
  function openSub(b, items) {
    const list = typeof items === 'function' && items.length === 0 ? items() : items;
    if (sub.classList.contains('on') && sub.dataset.for === b.textContent) return;
    if (watched) watched.querySelectorAll('.open').forEach((x) => x.classList.remove('open'));
    b.classList.add('open');
    sub.dataset.for = b.textContent;
    fill(sub, list);
    sub.style.left = '0px';
    sub.style.top = '0px';
    sub.classList.add('on');
    const r = b.getBoundingClientRect(),
      w = sub.offsetWidth,
      ht = sub.offsetHeight;
    let x = r.right + 4;
    if (x + w > innerWidth - 8) x = Math.max(8, r.left - w - 4);
    sub.style.left = Math.round(x) + 'px';
    sub.style.top = Math.round(Math.max(8, Math.min(r.top - 4, innerHeight - 8 - ht))) + 'px';
  }

  // ---------- what the selection is ----------
  const fileBox = () => {
    const b = h.box();
    const r1 = h.fileRow(b.r1);
    return { r: r1, c: b.c1, r2: r1 + (b.r2 - b.r1), c2: b.c2 };
  };
  const counts = () => {
    const b = h.box();
    return { nr: b.r2 - b.r1 + 1, nc: b.c2 - b.c1 + 1 };
  };
  const wholeRows = () => {
    const b = h.box();
    return b.c1 === 0 && b.c2 >= h.shownCols(h.sheet()) - 1;
  };
  const wholeCols = () => {
    const b = h.box();
    return b.r1 === 0 && b.r2 >= h.displayCount() - 1;
  };
  const noteAt = (s, r, c) => !!(s.notes && s.notes.has(key(r, c)));
  const linkAt = (s, r, c) => !!(s.links && s.links.has(key(r, c)));
  const dvAt = (s, r, c) =>
    (s.dv || []).some((o) => (o.ranges || []).some((b) => r >= b.r && r <= b.r2 && c >= b.c && c <= b.c2));

  // ---------- the menus ----------
  const K = {
    cut: () => T('{Mod+X}'),
    copy: () => T('{Mod+C}'),
    paste: () => T('{Mod+V}'),
    special: () => T('{Mod+Alt+V}'),
    values: () => T('{Mod+Shift+V}'),
    // Control on the Mac too, as in Excel there: ⌘+, ⌘- and ⌘0 are the window's zoom
    ins: () => keyLabel('Ctrl+#').replace('#', T('加号')),
    del: () => keyLabel('Ctrl+#').replace('#', T('减号')),
    hideR: () => T('{Mod+9}'),
    hideC: () => keyLabel('Ctrl+0'),
    // a Mac laptop's delete key is Backspace
    clear: () => (platform === 'mac' ? keyLabel('Backspace') : 'Delete'),
  };
  const pasteItems = () => [
    { label: '全部', k: K.paste(), run: () => pasteMenu('all') },
    { label: '仅粘贴数值', k: K.values(), run: () => pasteMenu('val') },
    { label: '仅粘贴格式', run: () => pasteMenu('fmt') },
    { label: '仅粘贴公式', run: () => pasteMenu('f') },
    { sep: true },
    { label: '转置', run: () => pasteMenu('tr') },
    { label: '保留原列宽', run: () => pasteMenu('w') },
    { label: '跳过空单元格', run: () => pasteMenu('skip') },
  ];
  const clipItems = () => [
    { label: '剪切', k: K.cut(), run: () => copyNow(true) },
    { label: os({ windows: '复制', mac: '拷贝' }), k: K.copy(), run: () => copyNow(false) },
    { label: '粘贴', k: K.paste(), run: () => pasteMenu('all') },
    { label: '选择性粘贴', k: K.special(), sub: pasteItems() },
  ];
  const insItems = () => {
    const { nr, nc } = counts();
    return [
      { label: T('在上方插入 {n} 行', { n: nr }), raw: true, run: () => act(() => insRows(true)) },
      { label: T('在下方插入 {n} 行', { n: nr }), raw: true, run: () => act(() => insRows(false)) },
      { label: T('在左侧插入 {n} 列', { n: nc }), raw: true, run: () => act(() => insCols(true)) },
      { label: T('在右侧插入 {n} 列', { n: nc }), raw: true, run: () => act(() => insCols(false)) },
      { sep: true },
      { label: os({ windows: '插入复制的单元格', mac: '插入拷贝的单元格' }), run: insertCopied },
      { label: '插入单元格，其余下移', run: () => act(insCellsDown) },
    ];
  };
  const delItems = () => {
    const { nr, nc } = counts();
    return [
      { label: nr > 1 ? T('删除所选 {n} 行', { n: nr }) : T('删除当前行'), raw: true, run: () => act(delRows) },
      { label: nc > 1 ? T('删除所选 {n} 列', { n: nc }) : T('删除当前列'), raw: true, run: () => act(delCols) },
      { label: '删除单元格，其余上移', run: () => act(delCellsUp) },
    ];
  };
  const hideItems = () => [
    { label: '隐藏当前行', k: K.hideR(), run: () => hooks.hideRows?.() },
    { label: '隐藏当前列', k: K.hideC(), run: () => hooks.hideCols?.() },
    { label: '取消隐藏', run: () => hooks.unhideAll?.() },
  ];
  function cellItems() {
    const s = h.sheet(),
      sel = h.sel(),
      r = h.fileRow(sel.r),
      c = sel.c;
    const note = noteAt(s, r, c);
    return [
      ...clipItems(),
      { sep: true },
      { label: '插入', k: K.ins(), sub: insItems() },
      { label: '删除', k: K.del(), sub: delItems() },
      { label: '隐藏', sub: hideItems() },
      { label: '取消合并并填充', run: unmergeFill },
      { sep: true },
      ...(note
        ? [
            { label: '查看批注', k: T('{Shift+F2}'), run: () => hooks.addComment?.(r, c) },
            { label: '删除批注', run: () => hooks.deleteComment?.(r, c) },
          ]
        : [{ label: '插入批注', k: T('{Shift+F2}'), run: () => hooks.addComment?.(r, c) }]),
      { label: dvAt(s, r, c) ? '修改下拉选项…' : '设置下拉选项…', run: () => hooks.openDvCard?.() },
      { label: linkAt(s, r, c) ? '编辑超链接…' : '超链接…', k: T('{Mod+K}'), run: () => hooks.openLinkCard?.() },
      { sep: true },
      { label: '设置单元格格式…', k: T('{Mod+1}'), run: () => hooks.openNumFormat?.() },
      { label: '清除内容', k: K.clear(), run: () => h.clearCells() },
      { label: '清除格式', run: () => act(clearFormat) },
    ];
  }
  /** The cell menu at a point on the screen; `then`: 'paste' | 'ins' | 'del' opens that submenu at once. */
  function cellMenu(x, y, then) {
    menu(cellItems(), [x, y]);
    if (!then) return;
    // the menu shows itself two frames on (shell openPop); its submenu opens with it
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const label = { paste: '选择性粘贴', ins: '插入', del: '删除' }[then];
        const b =
          watched
          && [...watched.querySelectorAll('button[data-sub]')].find((x_) => x_.firstChild.textContent === T(label));
        if (b) openSub(b, then === 'paste' ? pasteItems() : then === 'ins' ? insItems() : delItems());
      })
    );
  }
  // the cell menu beside the selected cell, for the keys that open it
  function menuAtSelection(then) {
    const r = selRect();
    cellMenu(Math.round(r.left + Math.min(r.right - r.left, 48)), Math.round(r.bottom + 2), then);
  }
  // the selection on screen, where it is (the frame glides there over a moment)
  function selRect() {
    const g = grid.boxRect(grid.snap(h.box())),
      o = g.home.getBoundingClientRect();
    return { left: o.left + g.x, top: o.top + g.y, right: o.left + g.x + g.w, bottom: o.top + g.y + g.h, w: g.w };
  }
  // grouping rows or columns (fmtbar.js draws the outline and does the work)
  const extraHeader = (isRow) =>
    hooks.groupRows
      ? [
          { sep: true },
          { label: '组合', run: () => (isRow ? hooks.groupRows : hooks.groupCols)?.() },
          { label: '取消组合', run: () => (isRow ? hooks.ungroupRows : hooks.ungroupCols)?.() },
        ]
      : [];
  function rowMenu(x, y) {
    const { nr } = counts();
    menu(
      [
        ...clipItems(),
        { sep: true },
        { label: T('在上方插入 {n} 行', { n: nr }), raw: true, run: () => act(() => insRows(true)) },
        { label: T('在下方插入 {n} 行', { n: nr }), raw: true, run: () => act(() => insRows(false)) },
        { label: nr > 1 ? T('删除所选 {n} 行', { n: nr }) : T('删除当前行'), raw: true, run: () => act(delRows) },
        { sep: true },
        { label: '隐藏当前行', k: K.hideR(), run: () => hooks.hideRows?.() },
        { label: '取消隐藏', run: () => (hooks.unhideRows || hooks.unhideAll)?.() },
        ...extraHeader(true),
      ],
      [x, y]
    );
  }
  const SPLITS = [
    ['按逗号分列', /[,，]/],
    ['按空格分列', /\s+/],
    ['按 Tab 分列', /\t/],
    ['按分号分列', /[;；]/],
    ['按「|」分列', /\|/],
    ['按「-」分列', /-/],
  ];
  function columnMenu(c, where) {
    const { nc } = counts();
    menu(
      [
        ...clipItems(),
        { sep: true },
        { label: '升序排列', run: () => sortColumn(c, true) },
        { label: '降序排列', run: () => sortColumn(c, false) },
        { label: '筛选', run: () => hooks.openFilter?.(c) },
        { sep: true },
        { label: T('在左侧插入 {n} 列', { n: nc }), raw: true, run: () => act(() => insCols(true)) },
        { label: T('在右侧插入 {n} 列', { n: nc }), raw: true, run: () => act(() => insCols(false)) },
        { label: nc > 1 ? T('删除所选 {n} 列', { n: nc }) : T('删除当前列'), raw: true, run: () => act(delCols) },
        { sep: true },
        { label: '隐藏当前列', k: K.hideC(), run: () => hooks.hideCols?.() },
        { label: '取消隐藏', run: () => (hooks.unhideCols || hooks.unhideAll)?.() },
        { label: '自适应列宽', run: () => h.fitColumn(c) },
        { sep: true },
        { label: '删除重复项…', run: () => askDuplicates(c) },
        { label: '分列', sub: SPLITS.map(([label, re]) => ({ label, run: () => splitColumn(c, re) })) },
        ...extraHeader(false),
      ],
      where
    );
  }

  // an action that F4 can repeat
  function act(run) {
    if (!editable()) return;
    run();
    remember(run);
  }

  // ---------- the clipboard ----------
  let clip = null,
    pending = null;
  // what is copied, kept here as well: within the window a paste takes formulas, styles and merged cells from it
  function capture(cut) {
    const s = h.sheet(),
      b = h.box(),
      book = h.book(),
      isBook = h.isBook();
    const rows = [];
    for (let d = b.r1; d <= b.r2; d++) rows.push(h.fileRow(d));
    const cols = [];
    for (let c = b.c1; c <= b.c2; c++) cols.push(c);
    const contiguous = rows.every((r, i) => r === rows[0] + i);
    const r0 = rows[0],
      c0 = b.c1;
    const raws = rows.map((r) => cols.map((c) => h.cellRaw(s, r, c)));
    const stys = isBook ? rows.map((r) => cols.map((c) => styleIdAt(book, s, r, c))) : null;
    const merges = contiguous
      ? (s.merges || [])
          .filter((m) => m.r >= r0 && m.r2 <= r0 + rows.length - 1 && m.c >= c0 && m.c2 <= b.c2)
          .map((m) => ({ r: m.r - r0, c: m.c - c0, r2: m.r2 - r0, c2: m.c2 - c0 }))
      : [];
    const keyed = (map) => {
      const out = [];
      if (!map) return out;
      rows.forEach((r, i) => cols.forEach((c, j) => map.has(key(r, c)) && out.push([i, j, map.get(key(r, c))])));
      return out;
    };
    const texts = rows.map((r) => cols.map((c) => h.fileText(s, r, c)));
    return {
      s,
      book,
      rows,
      cols,
      r: r0,
      c: c0,
      contiguous,
      raws,
      stys,
      merges,
      links: keyed(s.links),
      notes: keyed(s.notes),
      widths: cols.map((c) => grid.colWidth(c)),
      heights: rows.map((_, i) => grid.rowHeight(b.r1 + i)),
      text: clipboardText(texts),
      texts,
      cut,
    };
  }
  function htmlOf(cp) {
    const covered = new Set(),
      anchor = new Map();
    for (const m of cp.merges) {
      anchor.set(key(m.r, m.c), m);
      for (let i = m.r; i <= m.r2; i++)
        for (let j = m.c; j <= m.c2; j++) if (i !== m.r || j !== m.c) covered.add(key(i, j));
    }
    const rows = cp.rows.map((r, i) =>
      cp.cols.map((c, j) => {
        if (covered.has(key(i, j))) return null;
        const x = cp.raws[i][j],
          m = anchor.get(key(i, j));
        let n;
        try {
          const v = h.valueOf(cp.s, r, c);
          if (typeof v === 'number' && x !== '' && x != null && (typeof x === 'object' || /^-?[\d.]+$/.test(x))) n = v;
        } catch {
          // an error shows as its text
        }
        return {
          text: cp.texts[i][j],
          n,
          f: x && typeof x === 'object' && x.f != null ? x.f : undefined,
          style: cp.stys ? styleAt(cp.book, cp.s, r, c) : null,
          cs: m ? m.c2 - m.c + 1 : 1,
          rs: m ? m.r2 - m.r + 1 : 1,
        };
      })
    );
    return writeHtml(rows, { widths: cp.widths, heights: cp.heights, origin: { r: cp.r, c: cp.c } });
  }
  function onCopy(e, cut) {
    if (!h.opened() || h.typingNow()) return;
    e.preventDefault();
    if (cut && !editable()) return;
    clip = capture(cut);
    e.clipboardData.setData('text/plain', clip.text);
    try {
      e.clipboardData.setData('text/html', htmlOf(clip));
    } catch {
      // plain text is enough for anything else
    }
    const n = clip.rows.length * clip.cols.length;
    say(
      cut
        ? T('已剪切 {n} 个单元格；在目标位置按 {Mod+V} 粘贴', { n })
        : T(os({ windows: '已复制 {n} 个单元格', mac: '已拷贝 {n} 个单元格' }), { n })
    );
  }
  // the menu's Cut and Copy: the browser's own copy, so other programs get the cells too
  function copyNow(cut) {
    if (cut && !editable()) return;
    let done = false;
    const grab = (e) => {
      done = true;
      onCopy(e, cut);
    };
    addEventListener('copy', grab, { once: true, capture: true });
    try {
      document.execCommand('copy');
    } catch {
      // handled below
    }
    removeEventListener('copy', grab, { capture: true });
    if (!done) {
      clip = capture(cut);
      const n = clip.rows.length * clip.cols.length;
      say(
        cut
          ? T('已剪切 {n} 个单元格；在目标位置按 {Mod+V} 粘贴', { n })
          : T(os({ windows: '已复制 {n} 个单元格', mac: '已拷贝 {n} 个单元格' }), { n })
      );
    }
  }
  function onPaste(e) {
    if (!h.opened() || h.typingNow()) return;
    const mode = pending || 'all';
    pending = null;
    const text = e.clipboardData.getData('text/plain'),
      html = e.clipboardData.getData('text/html');
    if (!text && !html) return;
    e.preventDefault();
    pasteFrom(text, html, mode);
  }
  async function pasteMenu(mode) {
    if (!editable()) return;
    // what this window copied; else what the system clipboard holds, where the page may read it
    let text = '',
      html = '';
    try {
      if (platform === 'mac') {
        // the Edit menu's own paste, which reaches onPaste as ⌘V does
        h.stage.focus({ preventScroll: true });
        pending = mode;
        await invoke('paste_here');
        for (let i = 0; i < 25 && pending; i++) await new Promise((done) => setTimeout(done, 20));
        if (!pending) return;
        pending = null;
      } else if (navigator.clipboard && navigator.clipboard.read) {
        for (const item of await navigator.clipboard.read()) {
          if (item.types.includes('text/html')) html = await (await item.getType('text/html')).text();
          if (item.types.includes('text/plain')) text = await (await item.getType('text/plain')).text();
        }
      } else if (navigator.clipboard) text = await navigator.clipboard.readText();
    } catch {
      // the window lost the focus, or not allowed: what this window copied is all there is
    }
    if (!text && !html) {
      if (!clip) {
        say(T(os({ windows: '尚未复制任何单元格', mac: '尚未拷贝任何单元格' })));
        return;
      }
      text = clip.text;
    }
    pasteFrom(text, html, mode);
  }
  function pasteFrom(text, html, mode) {
    if (!editable()) return;
    const norm = (t) =>
      String(t || '')
        .replace(/\r\n?/g, '\n')
        .replace(/\n$/, '');
    if (clip && norm(text) === norm(clip.text) && clip.book === h.book()) {
      if (clip.cut && (mode === 'all' || mode === 'skip')) {
        cutPaste();
        return;
      }
      commit(plan(fromClip(clip), mode));
      return;
    }
    const t = html && readHtml(html);
    if (t && t.rows.length) commit(plan(fromTable(t), mode));
    else if (text) commit(plan(fromText(text), mode));
  }
  // a source to paste: h rows by w columns, at(i, j) → { raw } (this window) or { text, n, f, style } (elsewhere)
  function fromClip(cp) {
    const covered = new Set();
    for (const m of cp.merges)
      for (let i = m.r; i <= m.r2; i++)
        for (let j = m.c; j <= m.c2; j++) if (i !== m.r || j !== m.c) covered.add(key(i, j));
    return {
      H: cp.rows.length,
      W: cp.cols.length,
      at: (i, j) => ({
        raw: cp.raws[i][j],
        sty: cp.stys ? cp.stys[i][j] : undefined,
        covered: covered.has(key(i, j)),
        value: () => {
          try {
            return h.valueOf(cp.s, cp.rows[i], cp.cols[j]);
          } catch {
            return cp.texts[i][j];
          }
        },
        from: [cp.rows[i], cp.cols[j]],
      }),
      merges: cp.merges,
      widths: cp.widths,
    };
  }
  function fromTable(t) {
    const W = Math.max(...t.rows.map((r) => r.length), 1);
    const merges = [];
    t.rows.forEach((row, i) =>
      row.forEach(
        (x, j) => x && (x.cs > 1 || x.rs > 1) && merges.push({ r: i, c: j, r2: i + x.rs - 1, c2: j + x.cs - 1 })
      )
    );
    return {
      H: t.rows.length,
      W,
      at: (i, j) => {
        const x = t.rows[i] && t.rows[i][j];
        if (x === null) return { covered: true, text: '' };
        return { ...(x || { text: '' }), from: t.origin ? [t.origin.r + i, t.origin.c + j] : null };
      },
      merges,
      widths: t.widths,
    };
  }
  function fromText(text) {
    const g = parseClipboard(text);
    return {
      H: g.length,
      W: Math.max(1, ...g.map((r) => r.length)),
      at: (i, j) => ({ text: g[i] && g[i][j] != null ? g[i][j] : '' }),
      merges: [],
      widths: [],
    };
  }
  // a number format as the cell value's kind (sheet.js): '%', 'date', ',' or ''
  const kindOf = (code) => {
    if (!code) return '';
    const c = code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, '');
    if (/%/.test(c)) return '%';
    if (/y/i.test(c) || (/d/i.test(c) && /m/i.test(c))) return 'date';
    if (/#,##/.test(c)) return ',';
    return '';
  };
  /**
   * What a paste writes: cells [{ r, c, now, sty }], merged cells, widths, and the place it covers. mode: all, val
   * (values), fmt (formats), f (formulas), tr (transposed), w (with the source's widths), skip (blanks skipped).
   */
  function plan(src, mode, place) {
    const s = h.sheet(),
      b = place || h.box(),
      book = h.book(),
      isBook = h.isBook();
    const tr = mode === 'tr';
    const Hh = tr ? src.W : src.H,
      Ww = tr ? src.H : src.W;
    const rowOf = (i) => h.fileRow(b.r1 + i);
    const cells = [];
    const withValue = mode !== 'fmt',
      withStyle = isBook && mode !== 'val' && mode !== 'f';
    for (let i = 0; i < src.H; i++)
      for (let j = 0; j < src.W; j++) {
        const x = src.at(i, j);
        const [ti, tj] = tr ? [j, i] : [i, j];
        const r = rowOf(ti),
          c = b.c1 + tj;
        const old = h.cellRaw(s, r, c);
        const blank = x.raw !== undefined ? x.raw == null || x.raw === '' : !x.text && !x.f;
        if (mode === 'skip' && blank) continue;
        let now = old === undefined ? '' : old;
        if (withValue) {
          if (x.raw !== undefined || 'raw' in x) {
            const raw = x.raw == null ? '' : x.raw;
            const isF = raw && typeof raw === 'object' && raw.f != null;
            if (mode === 'val') {
              const v = isF ? x.value() : raw;
              now =
                typeof v === 'number'
                  ? isBook
                    ? { n: v, fmt: raw.fmt || '' }
                    : String(v)
                  : typeof v === 'boolean'
                    ? v
                      ? 'TRUE'
                      : 'FALSE'
                    : v && typeof v === 'object'
                      ? { n: v.n, fmt: v.fmt || '' }
                      : String(v ?? '');
            } else if (isF) now = { ...raw, f: shiftFormula(raw.f, r - x.from[0], c - x.from[1]), c: undefined };
            else if (mode === 'f' || !isF) now = raw;
          } else if (x.f && x.from && mode !== 'val')
            now = { f: shiftFormula(x.f, r - x.from[0], c - x.from[1]), fmt: kindOf(x.style && x.style.numFmt) };
          else if (typeof x.n === 'number' && isBook) now = { n: x.n, fmt: kindOf(x.style && x.style.numFmt) };
          // plain text goes in as typed text would (a formula typed with full-width marks too)
          else now = x.covered ? '' : h.fromTyped(x.text || '', old, true);
          if (now && typeof now === 'object' && now.c === undefined && 'c' in now) delete now.c;
        }
        let sty;
        if (withStyle) {
          if (x.sty !== undefined) sty = x.sty;
          // (plain text has no looks: the cells keep their own)
          else if (x.style !== undefined) sty = x.style ? styleId(book, x.style) : 0;
        }
        cells.push({ r, c, now, sty });
      }
    const area = { r: rowOf(0), c: b.c1, r2: rowOf(0) + Hh - 1, c2: b.c1 + Ww - 1 };
    const merges =
      mode === 'val' || mode === 'f'
        ? null
        : src.merges.map((m) =>
            tr
              ? { r: area.r + m.c, c: area.c + m.r, r2: area.r + m.c2, c2: area.c + m.r2 }
              : { r: area.r + m.r, c: area.c + m.c, r2: area.r + m.r2, c2: area.c + m.c2 }
          );
    const widths = mode === 'w' && !tr ? src.widths : null;
    return { cells, merges, widths, area, sel: { r1: b.r1, c1: b.c1, r2: b.r1 + Hh - 1, c2: b.c1 + Ww - 1 } };
  }
  const meets = (m, a) => !(m.r2 < a.r || m.r > a.r2 || m.c2 < a.c || m.c > a.c2);
  // writes a plan straight into the sheet (inside a step to undo that someone else makes)
  function write(s, p) {
    for (const x of p.cells) {
      h.setCell(s, x.r, x.c, x.now);
      if (x.sty !== undefined) h.setSty(s, x.r, x.c, x.sty);
    }
    if (p.merges) {
      const before = (s.merges || []).length;
      s.merges = (s.merges || []).filter((m) => !meets(m, p.area)).concat(p.merges);
      if (before || p.merges.length) touch(s, 'merges');
    }
    if (p.widths) {
      p.widths.forEach((w, j) => {
        if (w) s.widths[p.area.c + j] = Math.round(w);
      });
      touch(s, 'cols');
    }
  }
  function commit(p) {
    if (!p.cells.length && !(p.merges && p.merges.length)) return;
    const s = h.sheet(),
      at = h.at();
    const layered = (p.merges && (p.merges.length || (s.merges || []).some((m) => meets(m, p.area)))) || p.widths;
    h.select(p.sel.r1, p.sel.c1, p.sel.r2, p.sel.c2, false, false);
    if (layered) h.structuralAll((cur) => write(cur, p));
    else
      h.applyCells(
        p.cells.map((x) => {
          const old = h.cellRaw(s, x.r, x.c);
          return {
            s: at,
            r: x.r,
            c: x.c,
            old: old === undefined ? '' : old,
            now: x.now,
            ...(x.sty !== undefined ? { sty: x.sty } : {}),
          };
        })
      );
  }
  // a cut pasted: the cells move, with what belongs to them, and formulas that pointed at them follow
  function cutPaste() {
    const cp = clip;
    const b = h.box();
    if (!cp.contiguous) {
      commit(plan(fromClip(cp), 'all'));
      clip = null;
      return;
    }
    const to = { r: h.fileRow(b.r1), c: b.c1 };
    moveBlock(cp.s, { r: cp.r, c: cp.c, r2: cp.r + cp.rows.length - 1, c2: cp.c + cp.cols.length - 1 }, h.sheet(), to);
    clip = null;
  }
  /** Moves block `blk` (file rows) of sheet `from` to (to.r, to.c) of sheet `dst`, as one step to undo. */
  function moveBlock(from, blk, dst, to) {
    const dr = to.r - blk.r,
      dc = to.c - blk.c;
    if (!dr && !dc && from === dst) return;
    const book = h.book(),
      isBook = h.isBook();
    const H = blk.r2 - blk.r + 1,
      W = blk.c2 - blk.c + 1;
    const area = { r: to.r, c: to.c, r2: to.r + H - 1, c2: to.c + W - 1 };
    h.structuralAll(() => {
      const vals = [],
        stys = [];
      for (let i = 0; i < H; i++)
        for (let j = 0; j < W; j++) {
          const r = blk.r + i,
            c = blk.c + j;
          vals.push(h.cellRaw(from, r, c));
          stys.push(isBook ? styleIdAt(book, from, r, c) : undefined);
        }
      const inBlk = (k) => {
        const [r, c] = k.split(',').map(Number);
        return r >= blk.r && r <= blk.r2 && c >= blk.c && c <= blk.c2;
      };
      const inArea = (k) => {
        const [r, c] = k.split(',').map(Number);
        return r >= area.r && r <= area.r2 && c >= area.c && c <= area.c2;
      };
      const moved = {};
      for (const name of ['links', 'notes']) {
        moved[name] = [];
        if (from[name])
          for (const [k, v] of [...from[name]])
            if (inBlk(k)) {
              moved[name].push([k, v]);
              from[name].delete(k);
            }
      }
      const mergesIn = (from.merges || []).filter(
        (m) => m.r >= blk.r && m.r2 <= blk.r2 && m.c >= blk.c && m.c2 <= blk.c2
      );
      from.merges = (from.merges || []).filter((m) => !mergesIn.includes(m));
      // the place it leaves is emptied
      for (let i = 0; i < H; i++)
        for (let j = 0; j < W; j++) {
          h.setCell(from, blk.r + i, blk.c + j, '');
          if (isBook) h.setSty(from, blk.r + i, blk.c + j, undefined);
        }
      // the place it lands loses what it had
      for (const name of ['links', 'notes'])
        if (dst[name]) for (const k of [...dst[name].keys()]) if (inArea(k)) dst[name].delete(k);
      dst.merges = (dst.merges || []).filter((m) => !meets(m, area));
      const written = new Set();
      for (let i = 0; i < H; i++)
        for (let j = 0; j < W; j++) {
          let x = vals[i * W + j];
          if (x && typeof x === 'object' && x.f != null)
            x = { ...x, f: blockRefs(x.f, from.name, from.name, blk, dr, dc) };
          h.setCell(dst, to.r + i, to.c + j, x == null ? '' : x);
          if (isBook) h.setSty(dst, to.r + i, to.c + j, stys[i * W + j]);
          written.add(key(to.r + i, to.c + j));
        }
      for (const name of ['links', 'notes']) {
        if (!moved[name].length) continue;
        if (!dst[name]) dst[name] = new Map();
        for (const [k, v] of moved[name]) {
          const [r, c] = k.split(',').map(Number);
          dst[name].set(key(r + dr, c + dc), v);
        }
      }
      dst.merges = dst.merges.concat(
        mergesIn.map((m) => ({ ...m, r: m.r + dr, r2: m.r2 + dr, c: m.c + dc, c2: m.c2 + dc }))
      );
      for (const s of new Set([from, dst])) ['links', 'notes', 'merges', 'sty'].forEach((l) => touch(s, l));
      // formulas elsewhere that pointed at the cells follow them (on the same sheet)
      if (from === dst)
        for (const t of book)
          t.rows.forEach((row, r) =>
            (row || []).forEach((x, c) => {
              if (!x || typeof x !== 'object' || x.f == null || (t === dst && written.has(key(r, c)))) return;
              const f = blockRefs(x.f, from.name, t.name, blk, dr, dc);
              if (f !== x.f) h.setCell(t, r, c, { ...x, f });
            })
          );
    });
    if (dst === h.sheet()) {
      const d1 = displayOf(area.r);
      if (d1 != null) h.select(d1, area.c, d1 + H - 1, area.c2, false, false);
    }
  }
  // the display row of file row r (the same unless the rows are sorted or filtered)
  function displayOf(r) {
    for (let d = 0, n = h.displayCount(); d < n; d++) if (h.fileRow(d) === r) return d;
    return null;
  }

  // ---------- rows, columns and cells put in and taken out ----------
  const lend = () => ({ moveAll: h.moveAllFormulas, note: h.noteMove });
  function rowsAt(at, by, look) {
    h.structuralAll((s) => changeRows(s, at, by, { ...lend(), look: h.isBook() ? look : null }));
  }
  function colsAt(at, by, look) {
    h.structuralAll((s) => changeCols(s, at, by, { ...lend(), look: h.isBook() ? look : null }));
  }
  function insRows(above) {
    const b = h.box(),
      n = b.r2 - b.r1 + 1;
    const at = above ? h.fileRow(b.r1) : h.fileRow(b.r2) + 1;
    // new rows look like the selected ones (as Excel's take the look of the row above, or below at the top)
    rowsAt(at, n, above ? (at > 0 ? at - 1 : at) : at - 1);
    if (!above) h.select(b.r2 + 1, b.c1, b.r2 + n, b.c2, false, false);
  }
  function insCols(left) {
    const b = h.box(),
      n = b.c2 - b.c1 + 1;
    const at = left ? b.c1 : b.c2 + 1;
    colsAt(at, n, left ? at : at - 1);
    if (!left) h.select(b.r1, b.c2 + 1, b.r2, b.c2 + n, false, false);
  }
  function delRows() {
    const b = h.box(),
      n = b.r2 - b.r1 + 1;
    rowsAt(h.fileRow(b.r1), -n);
    say(T('已删除 {n} 行；按 {Mod+Z} 可撤销', { n }));
  }
  function delCols() {
    const b = h.box(),
      n = b.c2 - b.c1 + 1;
    colsAt(b.c1, -n);
    say(T('已删除 {n} 列；按 {Mod+Z} 可撤销', { n }));
  }
  // a merged cell lying across the edge of the cells that would move
  function splits(s, fb, down) {
    for (const m of s.merges || []) {
      if (down) {
        if (m.c2 < fb.c || m.c > fb.c2 || m.r2 < fb.r) continue;
        if (m.c < fb.c || m.c2 > fb.c2 || m.r < fb.r) return true;
      } else {
        if (m.r2 < fb.r || m.r > fb.r2 || m.c2 < fb.c) continue;
        if (m.r < fb.r || m.r2 > fb.r2 || m.c < fb.c) return true;
      }
    }
    return false;
  }
  function shiftCells(run, down) {
    const s = h.sheet(),
      fb = fileBox();
    if (splits(s, fb, down)) {
      say(T('目标区域含合并单元格，无法按此方式移动单元格'));
      return false;
    }
    h.structuralAll((cur) => run(cur, fb, h.book()));
    return true;
  }
  function insCellsDown() {
    shiftCells(shiftCellsDown, true);
  }
  function delCellsUp() {
    if (shiftCells(shiftCellsUp, true)) say(T('已删除单元格，下方单元格已上移'));
  }
  function insertCopied() {
    if (!editable()) return;
    if (!clip) {
      say(T(os({ windows: '请先复制单元格后再执行插入', mac: '请先拷贝单元格后再执行插入' })));
      return;
    }
    const s = h.sheet(),
      b = h.box(),
      cp = clip;
    const place = { r1: b.r1, c1: b.c1, r2: b.r1 + cp.rows.length - 1, c2: b.c1 + cp.cols.length - 1 };
    const r = h.fileRow(b.r1);
    const fb = { r, c: b.c1, r2: r + cp.rows.length - 1, c2: b.c1 + cp.cols.length - 1 };
    if (splits(s, fb, true)) {
      say(T('目标区域含合并单元格，无法按此方式移动单元格'));
      return;
    }
    h.structuralAll((cur) => {
      shiftCellsDown(cur, fb, h.book());
      write(cur, plan(fromClip(cp), 'all', place));
    });
    h.select(place.r1, place.c1, place.r2, place.c2, false, false);
  }
  function clearFormat() {
    if (hooks.clearFormat) {
      hooks.clearFormat();
      return;
    }
    if (!h.isBook()) return;
    const s = h.sheet(),
      b = h.box(),
      at = h.at(),
      list = [];
    for (let d = b.r1; d <= b.r2; d++) {
      const r = h.fileRow(d);
      for (let c = b.c1; c <= b.c2; c++) {
        if (!styleIdAt(h.book(), s, r, c)) continue;
        const old = h.cellRaw(s, r, c);
        list.push({ s: at, r, c, old: old === undefined ? '' : old, now: old === undefined ? '' : old, sty: 0 });
      }
    }
    if (list.length) h.applyCells(list);
  }

  // ---------- merged cells taken apart, every cell filled ----------
  function unmergeFill() {
    if (!editable()) return;
    const s = h.sheet(),
      fb = fileBox();
    const list = (s.merges || []).filter((m) => meets(m, fb) && (m.r2 > m.r || m.c2 > m.c));
    if (!list.length) {
      say(T('所选区域不含合并单元格'));
      return;
    }
    const b = h.box();
    showNote(fb.r, fb.c, {
      title: T('共 {n} 处合并单元格', { n: list.length }),
      text: T('合并单元格会影响排序与筛选结果。拆分后，各单元格将自动填入原合并值，版面与行对应关系保持一致。'),
      actions: [
        [
          T('拆分并填充'),
          () => {
            let k = 0;
            h.structuralAll((cur) => {
              const book = h.book();
              for (const m of list) {
                const x = h.cellRaw(cur, m.r, m.c),
                  st = h.isBook() ? styleIdAt(book, cur, m.r, m.c) : undefined;
                for (let r = m.r; r <= m.r2; r++)
                  for (let c = m.c; c <= m.c2; c++) {
                    if (r === m.r && c === m.c) continue;
                    const v =
                      x && typeof x === 'object' && x.f != null ? { ...x, f: shiftFormula(x.f, r - m.r, c - m.c) } : x;
                    h.setCell(cur, r, c, v == null ? '' : v);
                    if (st !== undefined) h.setSty(cur, r, c, st);
                    k++;
                  }
              }
              cur.merges = cur.merges.filter((m) => !list.includes(m));
              touch(cur, 'merges');
            });
            say(T('已拆分 {n} 处合并单元格，填充 {k} 个单元格', { n: list.length, k }));
          },
        ],
        [T('取消')],
      ],
      r2: h.fileRow(b.r2),
      c2: b.c2,
    });
  }

  // ---------- sorting kept in the file ----------
  /** Rows first… of sheet s put in `order` (order[i]: the row that goes to first + i), as one step to undo. */
  function sortRows(s, first, order) {
    if (h.readOnly()) {
      h.refuse();
      return -1;
    }
    const lastRow = first + order.length - 1;
    if ((s.merges || []).some((m) => m.r2 > m.r && m.r <= lastRow && m.r2 >= first)) return -1;
    let moved = 0;
    h.structuralAll(() => {
      moved = moveRows(s, first, order);
    });
    return moved;
  }
  function lastFilled(s, c) {
    for (let r = s.rows.length - 1; r >= 0; r--) {
      const x = h.cellRaw(s, r, c);
      if (x != null && x !== '') return r;
    }
    return -1;
  }
  function sortColumn(c, up) {
    if (!editable()) return;
    h.findHeader();
    const s = h.sheet(),
      first = h.hdr();
    let end = -1;
    for (let k = 0; k < h.colCount(s); k++) end = Math.max(end, lastFilled(s, k));
    // a totals row right under the data stays where it is (as the filter panel's sort leaves it)
    while (end > first + 1 && totalsRow(s.rows[end], end)) end--;
    if (end <= first) return;
    const val = (r) => {
      try {
        const v = h.valueOf(s, r, c);
        return v == null ? '' : v;
      } catch {
        return '';
      }
    };
    // the order is worked out when the rows move: after merged cells are split, their cells hold values too
    const orderOf = () => {
      const rows = [];
      for (let r = first; r <= end; r++) rows.push([val(r), r]);
      rows.sort((a, b) => {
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
      return rows.map((x) => x[1]);
    };
    // merged cells across the rows that move would be torn: the note offers to split and fill them, then sorts
    const torn = (s.merges || []).filter((m) => m.r2 > m.r && m.r <= end && m.r2 >= first);
    if (torn.length && hooks.askUnfill) {
      hooks.askUnfill({
        list: torn,
        then: (cur) => {
          if (cur.sort) cur.sort = null;
          moveRows(cur, first, orderOf());
          if (cur.x) touch(cur, 'rows');
        },
      });
      return;
    }
    if (s.sort) s.sort = null;
    const n = sortRows(s, first, orderOf());
    if (n < 0) say(T('所选区域含跨行合并单元格，无法排序'));
  }

  // ---------- 删除重复项 and 分列 ----------
  function askDuplicates(c) {
    if (!editable()) return;
    h.findHeader();
    const s = h.sheet(),
      first = h.hdr(),
      end = lastFilled(s, c);
    const seen = new Set(),
      dups = [];
    for (let r = first; r <= end; r++) {
      const t = h.fileText(s, r, c);
      if (t === '') continue;
      if (seen.has(t)) dups.push(r);
      else seen.add(t);
    }
    if (!dups.length) {
      say(T('当前列无重复项'));
      return;
    }
    showNote(first, c, {
      title: T('删除重复项'),
      text: T('按 {col} 列检查，共发现 {n} 行重复记录；删除后将仅保留首次出现的行。', {
        col: colName(c),
        n: dups.length,
      }),
      actions: [
        [
          T('删除 {n} 行', { n: dups.length }),
          () => {
            h.structuralAll((cur) => {
              // from the bottom up, runs of neighbouring rows at once
              for (let i = dups.length - 1; i >= 0;) {
                let j = i;
                while (j > 0 && dups[j - 1] === dups[j] - 1) j--;
                changeRows(cur, dups[j], -(i - j + 1), lend());
                i = j - 1;
              }
            });
            say(T('已删除 {n} 行重复记录；按 {Mod+Z} 可撤销', { n: dups.length }));
          },
        ],
        [T('取消')],
      ],
    });
  }
  function splitColumn(c, re) {
    if (!editable()) return;
    const s = h.sheet(),
      b = h.box();
    // the selected rows of the column, or all of it when the whole column is selected
    let r1 = h.fileRow(b.r1),
      r2 = h.fileRow(b.r2);
    if (wholeCols() || b.r1 === b.r2) {
      r1 = 0;
      r2 = lastFilled(s, c);
    }
    const parts = [];
    let most = 1;
    for (let r = r1; r <= r2; r++) {
      const x = h.cellRaw(s, r, c);
      if (x == null || typeof x !== 'string') {
        parts.push(null);
        continue;
      }
      const p = x.trim().split(re);
      parts.push(p);
      most = Math.max(most, p.length);
    }
    if (most < 2) {
      say(T('当前列无可分列的内容'));
      return;
    }
    const by = most - 1;
    h.structuralAll((cur) => {
      // room for the new columns right of this one, so nothing beside it is written over
      changeCols(cur, c + 1, by, lend());
      parts.forEach((p, i) => {
        if (!p) return;
        for (let j = 0; j < most; j++) h.setCell(cur, r1 + i, c + j, j < p.length ? h.fromTyped(p[j].trim(), '') : '');
      });
    });
    say(T('已拆分为 {n} 列', { n: most }));
  }

  // ---------- more than one block: Ctrl+click ----------
  let extra = [],
    keep = false;
  const extraEls = [];
  function drawExtra() {
    while (extraEls.length > extra.length) extraEls.pop().remove();
    extra.forEach((b, i) => {
      let e = extraEls[i];
      if (!e) e = extraEls[i] = el('i', 'sh-range extra');
      const g = grid.boxRect(grid.snap(b));
      if (e.parentElement !== g.home) g.home.appendChild(e);
      e.classList.toggle('over', g.over);
      e.style.transform = `translate(${g.x}px, ${g.y}px)`;
      e.style.width = g.w + 'px';
      e.style.height = g.h + 'px';
    });
  }
  function selected() {
    if (keep || !extra.length) return;
    extra = [];
    drawExtra();
  }
  /** From main.js's pointerdown on the cells: true when handled here (a border dragged). */
  function pointerDown(e) {
    if (e.button || e.target === h.handle) return false;
    if (nearEdge(e) && !e.shiftKey) {
      startMove(e);
      return true;
    }
    const adding = modKey(e) && !e.shiftKey;
    // Shift (with or without Ctrl) stretches the newest block and keeps the others, as Excel does
    if (adding || (e.shiftKey && extra.length)) {
      if (adding) {
        const b = span(h.box());
        if (!extra.some((x) => x.r1 === b.r1 && x.c1 === b.c1 && x.r2 === b.r2 && x.c2 === b.c2)) extra.push(b);
      }
      keep = true;
      const done = () => {
        keep = false;
        removeEventListener('pointerup', done, true);
      };
      addEventListener('pointerup', done, true);
      // the new block starts where the pointer is; main.js selects it and follows the drag
      requestAnimationFrame(drawExtra);
    }
    return false;
  }
  /** Every block selected, the main one last (display rows). */
  const ranges = () => [...extra, span(h.box())];

  // ---------- the figures for a selection, and which ones show ----------
  let shown = new Set(
    String(store.get(STATS_KEY) || 'sum,avg,count')
      .split(',')
      .filter((k) => STATS.some((x) => x[0] === k))
  );
  const statsBtn = el('button', 'tb sh-statsmore');
  statsBtn.type = 'button';
  statsBtn.id = 'statsMore';
  statsBtn.innerHTML = icon('down');
  statsBtn.addEventListener('mousedown', (e) => e.preventDefault());
  statsBtn.addEventListener('click', () => {
    sound();
    menu(
      STATS.map(([k, name]) => ({
        label: name,
        checked: shown.has(k),
        stay: true,
        run: (b) => {
          if (shown.has(k)) shown.delete(k);
          else shown.add(k);
          b.setAttribute('aria-checked', String(shown.has(k)));
          store.set(
            STATS_KEY,
            STATS.filter((x) => shown.has(x[0]))
              .map((x) => x[0])
              .join(',')
          );
          stats();
        },
      })),
      statsBtn
    );
  });
  /** Whether more than one cell is selected (a block, or several). */
  const many = () => !h.isOne() || extra.length > 0;
  /** The dock's figures for the selection, into h.statsEl; the reference with " 等" when there are several blocks. */
  function stats() {
    const s = h.sheet(),
      seen = new Set(),
      nums = [];
    let filled = 0;
    for (const b of ranges()) {
      const bb = grid.snap(b);
      for (let d = bb.r1; d <= bb.r2; d++) {
        const r = h.fileRow(d);
        if (r >= s.rows.length) continue;
        for (let c = bb.c1; c <= bb.c2; c++) {
          const k = key(r, c);
          if (seen.has(k)) continue;
          seen.add(k);
          let v;
          try {
            v = h.valueOf(s, r, c);
          } catch {
            continue;
          }
          if (v === '' || v == null) continue;
          filled++;
          if (typeof v === 'number') nums.push(v);
        }
      }
    }
    const put = (name, v) => {
      const e = el('span', 'sh-stat');
      e.append(el('i', '', T(name)), el('b', '', v));
      return e;
    };
    const sum = nums.reduce((a, b) => a + b, 0);
    const out = [];
    for (const [k, , short] of STATS) {
      if (!shown.has(k)) continue;
      if (k === 'sum' && nums.length) out.push(put(short, h.plain(sum)));
      else if (k === 'avg' && nums.length) out.push(put(short, h.plain(sum / nums.length)));
      else if (k === 'count') out.push(put(short, String(filled)));
      else if (k === 'ncount') out.push(put(short, String(nums.length)));
      else if (k === 'max' && nums.length) out.push(put(short, h.plain(Math.max(...nums))));
      else if (k === 'min' && nums.length) out.push(put(short, h.plain(Math.min(...nums))));
    }
    // named here, in the language on screen: the button comes and goes with the figures
    statsBtn.dataset.tip = T('选择显示的统计项');
    statsBtn.setAttribute('aria-label', T('选择显示的统计项'));
    h.statsEl.replaceChildren(...out, statsBtn);
    if (extra.length) h.refEl.textContent = T('{ref} 等', { ref: h.refEl.textContent });
  }

  // ---------- the selection's border dragged: the cells move (Ctrl: a copy) ----------
  function nearEdge(e) {
    if (h.readOnly() || !h.opened()) return false;
    // where the selection is, not where the frame is drawn: the frame glides there over a moment
    const r = selRect();
    if (!r.w || h.frameEl.parentElement == null) return false;
    const x = e.clientX,
      y = e.clientY,
      m = 4;
    const inX = x >= r.left - m && x <= r.right + m,
      inY = y >= r.top - m && y <= r.bottom + m;
    if (!inX || !inY) return false;
    // the fill handle's corner is the handle's
    if (x > r.right - 10 && y > r.bottom - 10) return false;
    return x <= r.left + m || x >= r.right - m || y <= r.top + m || y >= r.bottom - m;
  }
  let moving = null;
  const dropEl = el('i', 'sh-range drop');
  function startMove(e) {
    const host = e.currentTarget;
    const b = grid.snap(h.box()),
      at = h.hit(e);
    moving = { b, dr: at.d - b.r1, dc: at.c - b.c1, to: null, host };
    host.setPointerCapture(e.pointerId);
    e.preventDefault();
    const move = (ev) => {
      const p = h.hit(ev);
      const r1 = Math.max(0, p.d - moving.dr),
        c1 = Math.max(0, p.c - moving.dc);
      moving.to = { r1, c1, r2: r1 + (b.r2 - b.r1), c2: c1 + (b.c2 - b.c1) };
      const g = grid.boxRect(moving.to);
      if (dropEl.parentElement !== g.home) g.home.appendChild(dropEl);
      dropEl.style.transform = `translate(${g.x}px, ${g.y}px)`;
      dropEl.style.width = g.w + 'px';
      dropEl.style.height = g.h + 'px';
      dropEl.hidden = false;
    };
    const up = (ev) => {
      host.removeEventListener('pointermove', move);
      host.removeEventListener('pointerup', up);
      host.removeEventListener('pointercancel', up);
      dropEl.hidden = true;
      const m = moving;
      moving = null;
      if (!m.to || (m.to.r1 === b.r1 && m.to.c1 === b.c1) || ev.type === 'pointercancel') return;
      if (!editable()) return;
      // cells with content where the block lands (outside the block itself) are replaced: said once it's done
      const s0 = h.sheet();
      let replaced = 0;
      for (let d = m.to.r1; d <= m.to.r2; d++)
        for (let c = m.to.c1; c <= m.to.c2; c++) {
          if (d >= b.r1 && d <= b.r2 && c >= b.c1 && c <= b.c2) continue;
          const x = h.cellRaw(s0, h.fileRow(d), c);
          if (x != null && x !== '') replaced++;
        }
      const tell = () => replaced && say(T('已覆盖 {n} 个单元格的原有内容；按 {Mod+Z} 可撤销', { n: replaced }));
      if (modKey(ev)) {
        const cp = capture(false);
        commit(plan(fromClip(cp), 'all', m.to));
        remember(() => {});
        tell();
        return;
      }
      const s = h.sheet();
      const r = h.fileRow(b.r1);
      const contiguous =
        h.fileRow(b.r2) === r + (b.r2 - b.r1) && h.fileRow(m.to.r2) === h.fileRow(m.to.r1) + (m.to.r2 - m.to.r1);
      if (!contiguous) {
        say(T('请先清除筛选与排序后再移动单元格'));
        return;
      }
      moveBlock(s, { r, c: b.c1, r2: r + (b.r2 - b.r1), c2: b.c2 }, s, { r: h.fileRow(m.to.r1), c: m.to.c1 });
      tell();
    };
    host.addEventListener('pointermove', move);
    host.addEventListener('pointerup', up);
    host.addEventListener('pointercancel', up);
  }
  // the pointer over the border shows that it can be dragged
  for (const host of [h.bodyEl, h.frozenEl])
    host.addEventListener('pointermove', (e) => {
      if (moving || e.buttons) return;
      const on = nearEdge(e);
      if (on !== host.classList.contains('sh-grab')) host.classList.toggle('sh-grab', on);
    });

  // ---------- the fill handle: a series, or the cells repeated ----------
  /** Fills from block b (display rows) to to.r2 / to.c2. ctrl: Ctrl was held. copy: Ctrl+D/Ctrl+R, a plain copy. */
  function fillTo(b, to, ctrl = false, copy = false) {
    if (h.readOnly()) {
      h.refuse();
      h.select(b.r1, b.c1, b.r2, b.c2, false, false);
      return;
    }
    const s = h.sheet(),
      at = h.at(),
      book = h.book(),
      isBook = h.isBook(),
      list = [],
      down = to.r2 > b.r2;
    const put = (d, c, v, sty) => {
      const r = h.fileRow(d),
        old = h.cellRaw(s, r, c);
      const it = { s: at, r, c, old: old === undefined ? '' : old, now: v };
      if (sty !== undefined && styleIdAt(book, s, r, c) !== sty) it.sty = sty;
      list.push(it);
    };
    const repeat = (x, dr, dc) =>
      x && typeof x === 'object' && x.f != null
        ? { ...x, f: shiftFormula(x.f, dr, dc), c: undefined }
        : x == null
          ? ''
          : x;
    const tidy = (v) => {
      if (v && typeof v === 'object' && 'c' in v && v.c === undefined) delete v.c;
      return v;
    };
    if (down)
      for (let c = b.c1; c <= b.c2; c++) {
        const seed = [],
          stys = [];
        for (let d = b.r1; d <= b.r2; d++) {
          seed.push(h.cellRaw(s, h.fileRow(d), c));
          stys.push(isBook ? styleIdAt(book, s, h.fileRow(d), c) : undefined);
        }
        const gen = copy ? null : seriesOf(seed, ctrl);
        for (let d = b.r2 + 1; d <= to.r2; d++) {
          const off = d - b.r2,
            k = (off - 1) % seed.length;
          put(d, c, tidy(gen ? gen(off - 1) : repeat(seed[k], h.fileRow(d) - h.fileRow(b.r1 + k), 0)), stys[k]);
        }
      }
    else
      for (let d = b.r1; d <= b.r2; d++) {
        const r = h.fileRow(d),
          seed = [],
          stys = [];
        for (let c = b.c1; c <= b.c2; c++) {
          seed.push(h.cellRaw(s, r, c));
          stys.push(isBook ? styleIdAt(book, s, r, c) : undefined);
        }
        const gen = copy ? null : seriesOf(seed, ctrl);
        for (let c = b.c2 + 1; c <= to.c2; c++) {
          const off = c - b.c2,
            k = (off - 1) % seed.length;
          put(d, c, tidy(gen ? gen(off - 1) : repeat(seed[k], 0, c - (b.c1 + k))), stys[k]);
        }
      }
    h.select(b.r1, b.c1, to.r2, to.c2, false, false);
    if (list.length) h.applyCells(list);
  }
  /** The fill handle double-clicked: down as far as the column beside it has cells. */
  function fillToEnd() {
    const s = h.sheet(),
      b = grid.snap(h.box());
    const filled = (d, c) => {
      if (c < 0) return false;
      const r = h.fileRow(d);
      const x = h.cellRaw(s, r, c);
      return r < s.rows.length && x != null && x !== '';
    };
    const side = filled(b.r2, b.c1 - 1) || filled(b.r2 + 1, b.c1 - 1) ? b.c1 - 1 : b.c2 + 1;
    let end = b.r2;
    const n = h.displayCount();
    while (end + 1 < n && filled(end + 1, side)) end++;
    if (end > b.r2) fillTo(b, { r2: end, c2: b.c2 });
  }

  // ---------- keys ----------
  const blocked = () => !h.opened() || h.typingNow() || !!document.querySelector('.ask-wrap.on, .dlg.on, .set.on');
  early = (e) => {
    if (!e.ctrlKey || e.metaKey || e.altKey || blocked()) return;
    // by the character typed as well as by the key, so other keyboard layouts get it too
    const plus = e.key === '+' || (e.shiftKey && e.code === 'Equal') || e.code === 'NumpadAdd',
      minus = (!e.shiftKey && (e.key === '-' || e.code === 'Minus')) || e.code === 'NumpadSubtract';
    if (!plus && !minus) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!editable()) return;
    // whole rows or columns go at once; a block asks how, as Excel does
    if (wholeRows()) act(plus ? () => insRows(true) : delRows);
    else if (wholeCols()) act(plus ? () => insCols(true) : delCols);
    else menuAtSelection(plus ? 'ins' : 'del');
  };
  /** main.js's keys, after its own checks that nothing is being typed: true when the key was handled here. */
  function keys(e) {
    const mod = modKey(e),
      k = e.key;
    if (mod && !e.shiftKey && !e.altKey && (k === 'PageDown' || k === 'PageUp')) {
      e.preventDefault();
      const book = h.book(),
        n = book.length,
        dir = k === 'PageDown' ? 1 : -1;
      for (let i = 1; i < n; i++) {
        const j = (((h.at() + dir * i) % n) + n) % n;
        if (!book[j].hidden) {
          h.switchSheet(j);
          break;
        }
      }
      return true;
    }
    // (the Mac's ⌥ makes another character of the letter, √: then the key says which it was)
    if (mod && e.altKey && (k.toLowerCase() === 'v' || (!/^[a-z]$/i.test(k) && e.code === 'KeyV'))) {
      e.preventDefault();
      menuAtSelection('paste');
      return true;
    }
    if (mod && e.shiftKey && !e.altKey && k.toLowerCase() === 'v') {
      // the Mac's web view pastes on ⌘V alone: no paste event follows ⇧⌘V there
      if (platform === 'mac') {
        e.preventDefault();
        pasteMenu('val');
        return true;
      }
      // the paste that follows takes values only
      pending = 'val';
      setTimeout(() => (pending = null), 400);
      return true;
    }
    if (k === 'F4' && !mod && !e.altKey && !e.shiftKey) {
      e.preventDefault();
      if (editable()) repeat();
      return true;
    }
    return false;
  }

  // ---------- sheet tabs: their menu, renaming, colour, hiding, grid lines ----------
  function layerStep(apply, undo) {
    apply();
    h.pushHist({ layer: { undo, redo: apply } });
  }
  function tabMenu(i, btn, x, y) {
    const book = h.book(),
      s = book[i];
    const hidden = book.map((t, j) => [t, j]).filter(([t]) => t.hidden && t.hidden !== 'veryHidden');
    menu(
      [
        { label: '重命名', run: () => renameTab(i) },
        {
          label: '标签颜色',
          sub: () => {
            const cur = String(s.tab || '').toLowerCase(),
              known = !cur || TAB_COLOURS.some(([c]) => c.toLowerCase() === cur);
            return [
              { label: '无颜色', pressed: !cur, run: () => tabColour(s, null) },
              ...TAB_COLOURS.map(([c, name]) => ({
                label: name,
                dot: c,
                pressed: c.toLowerCase() === cur,
                run: () => tabColour(s, c),
              })),
              // a colour the file gave the tab that is not among these: shown as it is
              ...(known ? [] : [{ label: cur.toUpperCase(), raw: true, dot: cur, pressed: true, run: () => {} }]),
            ];
          },
        },
        { label: '隐藏工作表', run: () => hideSheet(i) },
        ...(hidden.length
          ? [
              {
                label: '取消隐藏工作表',
                sub: hidden.map(([t, j]) => ({ label: t.name, raw: true, run: () => h.unhideSheet(j) })),
              },
            ]
          : []),
        { sep: true },
        {
          label: '显示网格线',
          checked: s.grid !== false,
          stay: true,
          run: (b) => {
            gridLines(s);
            b.setAttribute('aria-checked', String(s.grid !== false));
          },
        },
      ],
      [x, y]
    );
  }
  function tabColour(s, c) {
    if (!editable()) return;
    const was = s.tab;
    const set = (v) => () => {
      if (v) s.tab = v;
      else delete s.tab;
      touch(s, 'tab');
      h.drawTabs();
    };
    layerStep(set(c), set(was));
  }
  function hideSheet(i) {
    if (!editable()) return;
    const book = h.book();
    if (book.filter((t) => !t.hidden).length < 2) {
      say(T('至少需保留一张可见工作表'));
      return;
    }
    const s = book[i];
    if (i === h.at()) {
      for (let k = 1; k < book.length; k++) {
        const j = (i + k) % book.length;
        if (!book[j].hidden) {
          h.switchSheet(j);
          break;
        }
      }
    }
    const set = (v) => () => {
      if (v) s.hidden = v;
      else delete s.hidden;
      touch(s, 'hidden');
      h.drawTabs();
    };
    layerStep(set('hidden'), set(null));
    say(T('已隐藏工作表「{name}」', { name: s.name }));
  }
  function gridLines(s) {
    if (!editable()) return;
    const was = s.grid;
    const set = (v) => () => {
      if (v === false) s.grid = false;
      else delete s.grid;
      touch(s, 'grid');
    };
    layerStep(set(was === false ? true : false), set(was));
  }
  function nameProblem(name, s) {
    if (!name) return T('工作表名称不能为空');
    if (BAD_NAME.test(name) || /^'|'$/.test(name)) return T('工作表名称不能包含以下字符：\\ / ? * [ ] :');
    if (h.book().some((t) => t !== s && t.name.toLowerCase() === name.toLowerCase()))
      return T('已存在名为「{name}」的工作表', { name });
    return '';
  }
  // every formula, chart and name that points at sheet `from` points at `to` instead
  function renameIn(s, from, to) {
    renameSheet(h.book(), s, to, h.setCell);
  }
  function renameTab(i) {
    if (!editable()) return;
    const s = h.book()[i],
      btn = h.tabSeg.querySelector('#tab-' + i);
    if (!btn) return;
    const old = s.name;
    const input = el('input', 'sh-tabname');
    input.type = 'text';
    input.value = old;
    input.maxLength = 31;
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.setAttribute('aria-label', T('工作表名称'));
    for (const n of [...btn.childNodes]) if (n.nodeType === 3) n.remove();
    btn.appendChild(input);
    const measure = document.createElement('canvas').getContext('2d');
    const fit = () => {
      const cs = getComputedStyle(input);
      measure.font = cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
      input.style.width = Math.max(24, Math.ceil(measure.measureText(input.value).width) + 4) + 'px';
    };
    for (const ev of ['pointerdown', 'mousedown', 'click', 'dblclick'])
      input.addEventListener(ev, (e) => e.stopPropagation());
    inkfall(input);
    fit();
    input.addEventListener('input', fit);
    input.focus();
    input.select();
    let done = false;
    const finish = (save) => {
      if (done) return;
      done = true;
      const name = input.value.trim();
      if (save && name !== old) {
        const bad = nameProblem(name, s);
        if (bad) say(bad);
        else {
          layerStep(
            () => {
              renameIn(s, old, name);
              h.drawTabs();
            },
            () => {
              renameIn(s, name, old);
              h.drawTabs();
            }
          );
          return;
        }
      }
      h.drawTabs();
    };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.isComposing) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        finish(true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        finish(false);
      }
    });
    input.addEventListener('blur', () => finish(true));
  }
  h.tabSeg.addEventListener('contextmenu', (e) => {
    const b = e.target.closest('.sg');
    if (!b || !/^tab-\d+$/.test(b.id)) return;
    e.preventDefault();
    const i = +b.id.slice(4);
    if (i !== h.at()) h.switchSheet(i);
    tabMenu(i, b, e.clientX, e.clientY);
  });
  h.tabSeg.addEventListener('dblclick', (e) => {
    const b = e.target.closest('.sg');
    if (b && /^tab-\d+$/.test(b.id) && !e.target.closest('input')) renameTab(+b.id.slice(4));
  });

  Object.assign(hooks, {
    sortRows,
    remember,
    cellMenu: (x, y) => cellMenu(x, y),
    ranges,
  });

  return {
    cellMenu,
    rowMenu,
    columnMenu,
    onCopy,
    onPaste,
    keys,
    pointerDown,
    selected,
    drawExtra,
    many,
    stats,
    fill: fillTo,
    fillToEnd,
    sortRows,
    act,
  };
}
