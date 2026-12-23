// Comparing the sheet in view with another version of it: another file (picked with the system's dialog, held by the
// Rust side beside the open one) or another sheet of the same workbook. The comparison is shown in place of the
// sheet, read-only, with the rows taken out put back where they were: changed cells, added and removed rows and
// formulas whose result followed a change each have their colour, their tip ("old → now") and a stop on the card's
// up/down buttons. Leaving the comparison brings the workbook back as it was; nothing of it is ever saved.
import { el, icon, sound } from '@dotany/web/shared.js';
import { T, num } from '@dotany/web/i18n.js';
import { openWithPassword } from '@dotany/web/password.js';
import * as own from './backend.js';
import { readXlsx } from './xlsx.js';
import { parseDelimited, sniffDelimiter, formatNumber, epoch } from './sheet.js';
import { adoptLayers } from './grid/draw.js';
import { general } from './numfmt.js';
import { compareSheets } from './diff.js';
import { hooks } from './hooks.js';

const esc = (s) =>
  String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const CANT = {
  refused: '暂不支持该文件格式。',
  damaged: '文件已损坏，或并非有效的电子表格。',
  missing: '未找到该文件，可能已被移动或删除。',
  locked: '此表格的加密方式暂不支持。',
};
// what a cell of the other version shows: its value, or a formula's saved result
const oldValue = (x) => {
  if (x == null || x === '') return '';
  if (typeof x === 'string') return x;
  if (x.f == null) return x.n;
  if (x.c == null || x.c === '') return undefined;
  return typeof x.c === 'object' ? x.c.n : x.c;
};
// (a workbook shows a number with no format of its own as General does, in a cell's width; a text table in full)
let bookish = false;
const oldText = (x) => {
  const v = oldValue(x);
  if (v === undefined) return '';
  if (typeof v === 'number') return x && x.fmt ? formatNumber(v, x.fmt) : bookish ? general(v) : formatNumber(v, '');
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  return String(v);
};

/**
 * h: the window (main.js filesHost): opened(), commit(), book(), at(), sheet(), frozenRows(s), value(s, r, c)
 * (throws a formula's error), text(s, r, c), makeSheet(name, rows, widths), aside(view | null), select(d, c),
 * reveal(d, c), grid(), say(text), shell, stage().
 */
export function setupCompare(h) {
  const card = el('div', 'x-cmp');
  card.id = 'compareCard';
  card.setAttribute('role', 'region');
  document.body.appendChild(card);
  let on = null; // { s (the comparison's sheet), stops: [[r, c]], i }

  // ---------- reading the other version ----------
  async function readOther(path) {
    const r = await openWithPassword((pw) => own.compareOpen(path, pw), '此表格受密码保护');
    if (!r || r.status === 'abandoned') {
      own.compareClose();
      return null;
    }
    if (r.status !== 'ok') {
      own.compareClose();
      sound();
      h.say(T(CANT[r.status] || CANT.damaged));
      return null;
    }
    try {
      let sheets;
      if (r.kind === 'xlsx' || r.kind === 'xlsm') {
        const got = readXlsx(new Uint8Array(await own.compareBytes()));
        sheets = got.sheets;
      } else if (r.kind === 'csv' || r.kind === 'tsv') {
        const d = await own.compareText(null);
        const parsed = parseDelimited(d.text, r.kind === 'tsv' ? '\t' : sniffDelimiter(d.text, r.name));
        sheets = [{ name: r.name.replace(/\.[^.]+$/, ''), rows: parsed.rows }];
      } else {
        const m = await own.compareModel();
        sheets = m.sheets.map((s) => ({
          name: s.name,
          rows: s.rows.map((row) => row.map((x) => (x == null ? '' : x))),
        }));
      }
      return { name: r.name, sheets };
    } catch {
      sound();
      h.say(T(CANT.damaged));
      return null;
    } finally {
      own.compareClose();
    }
  }

  /** 和另一个版本对比…: picks a file and compares the sheet in view with its sheet of the same name (or place). */
  async function withFile() {
    if (!h.opened()) return;
    h.commit();
    const path = await own.comparePick(T('电子表格'));
    if (!path) return;
    // the file in view's days stay counted as they are; a text table's numbers don't depend on it
    const base = epoch.base;
    const other = await readOther(path);
    epoch.base = base;
    if (!other || !other.sheets.length) return;
    const cur = h.sheet(),
      i = h.book().indexOf(cur);
    const s = other.sheets.find((x) => x.name === cur.name) || other.sheets[i] || other.sheets[0];
    show(s.rows, other.name, cur);
  }
  /** Compares the sheet in view (now) with sheet `si` of the same workbook (as old). */
  function withSheet(si) {
    if (!h.opened()) return;
    h.commit();
    const book = h.book(),
      cur = h.sheet(),
      old = book[si];
    if (!old || old === cur) return;
    // the other sheet's formulas are worked out as they are now
    const rows = old.rows.map((row, r) =>
      (row || []).map((x, c) => {
        if (!x || typeof x !== 'object' || x.f == null) return x;
        let v;
        try {
          v = h.value(old, r, c);
        } catch (e) {
          v = e && e.code ? e.code : '';
        }
        return { f: x.f, c: v, fmt: x.fmt };
      })
    );
    show(rows, old.name, cur);
  }

  // ---------- the comparison's sheet ----------
  function show(oldRows, label, cur) {
    const first = h.frozenRows(cur);
    bookish = !!(h.book().styles && h.book().styles.length);
    const res = compareSheets(
      {
        rows: oldRows,
        value: (r, c) => oldValue((oldRows[r] || [])[c]),
        text: (r, c) => oldText((oldRows[r] || [])[c]),
      },
      {
        rows: cur.rows,
        value: (r, c) => {
          try {
            return h.value(cur, r, c);
          } catch {
            return undefined;
          }
        },
        text: (r, c) => h.text(cur, r, c),
      },
      first
    );
    const { counts } = res;
    if (!counts.chg && !counts.calc && !counts.add && !counts.del) {
      h.say(T('两个版本无差异'));
      return;
    }
    // rows of both versions, each cell as it shows now (a formula as its result), in the order matched
    const nowCell = (r, c) => {
      const x = (cur.rows[r] || [])[c];
      if (!x || typeof x !== 'object' || x.f == null) return x === undefined ? '' : x;
      let v;
      try {
        v = h.value(cur, r, c);
      } catch (e) {
        return e && e.code ? e.code : '#VALUE!';
      }
      return typeof v === 'number'
        ? { n: v, fmt: x.fmt }
        : typeof v === 'boolean'
          ? v
            ? 'TRUE'
            : 'FALSE'
          : v == null
            ? ''
            : String(v);
    };
    const thenCell = (x) => {
      const v = oldValue(x);
      if (v === undefined) return '';
      return typeof v === 'number' ? { n: v, fmt: x && x.fmt } : typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : v;
    };
    const rows = [],
      sty = [],
      rowH = {};
    res.rows.forEach((m, i) => {
      if (m.k === 'del') {
        rows.push((oldRows[m.o] || []).map(thenCell));
        return;
      }
      const src = cur.rows[m.n] || [];
      rows.push(src.map((_, c) => nowCell(m.n, c)));
      if (cur.sty && cur.sty[m.n]) sty[i] = cur.sty[m.n];
      if (cur.rowH && cur.rowH[m.n] != null) rowH[i] = cur.rowH[m.n];
    });
    const s = h.makeSheet(cur.name, rows, { ...cur.widths });
    adoptLayers(s, {
      sty,
      rowH,
      defH: cur.defH,
      defW: cur.defW,
      colSty: cur.colSty,
      freeze: cur.freeze,
      grid: cur.grid,
      colHidden: cur.colHidden ? [...cur.colHidden] : null,
    });
    s.headerOn = cur.headerOn;
    s.cmp = res;
    const stops = [];
    res.rows.forEach((m, i) => {
      if (m.k === 'add' || m.k === 'del') {
        stops.push([i, 0]);
        return;
      }
      for (let c = 0; c < res.cols; c++) if (res.cells.has(i + ',' + c)) stops.push([i, c]);
    });
    const book = Object.assign([s], { styles: h.book().styles, dxfs: h.book().dxfs });
    if (!h.aside({ book })) return;
    on = { s, stops, i: 0 };
    s.sel = { r: stops[0][0], c: stops[0][1], r2: stops[0][0], c2: stops[0][1] };
    // the card: what is compared with, what each colour is, and the way from one difference to the next
    const part = (k, n, words) => (n ? `<span><i class="${k}"></i>${esc(T(words, { n: num(n) }))}</span>` : '');
    card.innerHTML =
      `<div class="hd"><b>${esc(T('对比'))}</b><span></span></div>`
      + `<div class="lg">${part('chg', counts.chg, '修改 {n} 格')}${part('add', counts.add, '新增 {n} 行')}${part('del', counts.del, '删除 {n} 行::对比结果')}${counts.calc ? `<span><i class="calc"></i>${esc(T('公式重算'))}</span>` : ''}</div>`
      + `<div class="ft"><button class="tb" type="button" id="cmpUp">${icon('up')}</button><button class="tb" type="button" id="cmpDn">${icon('down')}</button><span class="pos" id="cmpPos"></span><button class="btn soft" type="button" id="cmpOut">${esc(T('退出对比'))}</button></div>`;
    card.querySelector('.hd span').textContent = label;
    card.querySelector('#cmpUp').dataset.tip = T('上一处');
    card.querySelector('#cmpDn').dataset.tip = T('下一处');
    card.querySelectorAll('button').forEach((b) => b.addEventListener('mousedown', (e) => e.preventDefault()));
    card.querySelector('#cmpUp').addEventListener('click', () => {
      sound();
      go(on.i - 1);
    });
    card.querySelector('#cmpDn').addEventListener('click', () => {
      sound();
      go(on.i + 1);
    });
    card.querySelector('#cmpOut').addEventListener('click', () => {
      sound();
      leave();
    });
    card.style.top = Math.round(h.shell.chrome.getBoundingClientRect().bottom + 12) + 'px';
    card.classList.add('on');
    requestAnimationFrame(() => go(0));
  }

  function go(i) {
    if (!on) return;
    const n = on.stops.length;
    on.i = ((i % n) + n) % n;
    const [r, c] = on.stops[on.i];
    h.select(r, c);
    h.reveal(r, c);
    card.querySelector('#cmpPos').textContent = T('第 {i} 处，共 {n} 处', { i: num(on.i + 1), n: num(n) });
    // the difference's tip, as the pointer resting on the cell shows it
    setTimeout(() => {
      if (!on) return;
      // the cell's place is in the coordinates of the grid the tip is drawn in
      const g = h.grid(),
        rect = g.cellRect(r, c, c),
        tip = document.getElementById('cellTip');
      if (!rect || !tip || !tip.parentElement) return;
      const box = tip.parentElement.getBoundingClientRect();
      g.showTip(box.left + rect.x + Math.min(rect.w / 2, 40), box.top + rect.y + rect.h / 2);
    }, 200);
  }

  /** Back to the workbook as it was. `drop`: the workbook itself is going away (closed, another opened). */
  function leave(drop = false) {
    if (!on) return;
    on = null;
    card.classList.remove('on');
    h.grid().hideTip();
    h.aside(null, drop);
  }

  // ---------- what the grid draws for the comparison ----------
  Object.assign(hooks, {
    diffMark(s, r, c) {
      // cells just put back for the person (recovered work): a short glow
      if (s.flash && s.flash.has(r + ',' + c)) return 'flash';
      const m = s.cmp;
      if (!m) return null;
      const row = m.rows[r];
      if (!row) return null;
      if (row.k === 'add') return 'df-add';
      if (row.k === 'del') return 'df-del';
      const d = m.cells.get(r + ',' + c);
      return d ? 'df-' + d.k : null;
    },
    rowMark(s, r) {
      const row = s.cmp && s.cmp.rows[r];
      if (!row) return null;
      if (row.k === 'add') return { cls: 'df-add' };
      if (row.k === 'del') return { cls: 'df-del', text: '\u2212' };
      return null;
    },
    cellTip(s, r, c) {
      const m = s.cmp;
      if (!m) return '';
      const row = m.rows[r];
      if (!row) return '';
      if (row.k === 'add') return `<div class="who">${esc(T('新增行'))}<span>${esc(T('旧版本中不存在'))}</span></div>`;
      if (row.k === 'del')
        return `<div class="who">${esc(T('已删除行'))}<span>${esc(T('仅存在于旧版本'))}</span></div>`;
      const d = m.cells.get(r + ',' + c);
      if (!d) return '';
      return (
        `<div class="who">${esc(T(d.k === 'calc' ? '公式结果已更新' : '已修改'))}<span>${esc(T('旧版本 → 当前'))}</span></div>`
        + T('{was}　→　{now}', { was: esc(d.was), now: `<b style="font-weight:600">${esc(h.text(s, r, c))}</b>` })
      );
    },
    compareWith: (si) => withSheet(si),
    comparing: () => !!on,
    leaveCompare: (drop) => leave(drop),
  });

  return {
    withFile,
    withSheet,
    leave,
    active: () => !!on,
    /** Items for the file menu (cfg.fileItems). */
    menuItems() {
      if (!h.opened()) return [];
      const items = [{ value: 'cmp', label: '与其他版本对比…', run: () => withFile() }];
      const others = h.book().filter((s) => !s.hidden && s !== h.sheet());
      if (others.length && !on)
        items.push({
          value: 'cmpSheet',
          label: '与其他工作表对比…',
          run: () => pickSheet(),
        });
      return items;
    },
  };

  // the other sheets of the workbook, under the file button, to compare the one in view with
  function pickSheet() {
    const book = h.book(),
      cur = h.sheet();
    const items = book
      .map((s, i) => ({ s, i }))
      .filter(({ s }) => !s.hidden && s !== cur)
      .map(({ s, i }) => ({ value: i, label: s.name, raw: true }));
    // placed under the file button, as a menu of its own (the file button's own menu has just closed)
    const r = (h.shell.head.querySelector('.file') || h.shell.head).getBoundingClientRect();
    h.shell.openPop(h.shell.head, items, (i) => withSheet(i), { at: [r.left, r.bottom + 6] });
  }
}
