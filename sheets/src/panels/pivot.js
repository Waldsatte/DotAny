// Pivot tables: a sheet of its own that groups the rows of a block of another sheet by some of its columns and works out
// sums, averages, counts, largest and smallest values of others, built again whenever its panel changes. The sheet
// holds plain values with their looks (written so into the workbook); what it was built from stays with the sheet in
// the window (s.panel.pivot) while the workbook is open.
import { el } from '@dotany/web/shared.js';
import { T, num } from '@dotany/web/i18n.js';
import { colName } from '../sheet.js';
import { pivotKit, AGG } from './model.js';
import { touch } from '../layers.js';
import { hooks } from '../hooks.js';

const aggName = (a) => T((AGG.find((x) => x[0] === a) || AGG[0])[1]);

export function setupPivot(P) {
  const { ctx } = P;
  const pivotOf = (s = ctx.sheet()) => (s && s.panel && s.panel.pivot) || null;
  const sourceOf = (pv) => ctx.book().find((x) => x.name === pv.src) || null;

  const kit = pivotKit({ book: () => ctx.book(), text: ctx.text, value: ctx.value, T, num });
  const fields = (pv) => kit.fields(pv);
  const keyAt = (s, r, c) => kit.keyAt(s, r, c);
  /** Fills pivot sheet ps from its source: values, looks, widths. Inside a step. */
  function build(ps) {
    const got = kit.build(pivotOf(ps));
    ps.rows = got.rows;
    ps.sty = got.sty;
    if (ps.x) ps.x.src = [];
    ps.widths = got.widths;
    P.own(ps).pivotMarks = got.marks;
    P.own(ps).pivotIds = got.ids;
    ps.view = null;
    touch(ps, 'sty');
    touch(ps, 'cols');
  }
  /** One change to the pivot table of sheet ps (its settings copied first, so the step before keeps the old ones). */
  const change = (ps, run) =>
    P.bookStep([ps], () => {
      const own = P.own(ps);
      own.pivot = structuredClone(own.pivot);
      if (run(own.pivot) === false) return false;
      build(ps);
    });

  const markOf = hooks.cellMark;
  hooks.cellMark = (s, r, c) => {
    const m = s.panel && s.panel.pivotMarks && s.panel.pivotMarks[r + ',' + c];
    return m || (markOf ? markOf(s, r, c) : null);
  };

  // ---------- the panel ----------
  function draw(side) {
    const ps = ctx.sheet(),
      pv = pivotOf(ps);
    if (!pv) {
      P.close('pivot');
      return;
    }
    const F = fields(pv),
      ok = (n) => F.some((x) => x.name === n);
    const body = P.frame(side, '数据透视表');
    body.appendChild(
      el(
        'p',
        'pv-intro dyn',
        T('按指定列对明细数据分组并计算合计、平均值等汇总结果；调整下方配置后，左侧透视表将实时更新。')
      )
    );
    const src = el('div', 'fld'),
      sl = P.label('数据来源'),
      line = el('div', 'uline');
    sl.style.margin = '0';
    line.innerHTML = '<span class="tk r0"></span>';
    line.firstChild.textContent =
      pv.src + '!' + colName(pv.area.c) + (pv.area.r + 1) + ':' + colName(pv.area.c2) + (pv.area.r2 + 1);
    src.append(sl, line);
    body.appendChild(src);
    const pick = (k, i, label, more) => {
      const b = P.button('btn soft sh-colbtn pv-pick', '<span></span>' + P.icon('chevron'), () => menu(ps, k, i, b));
      b.firstChild.textContent = label;
      if (more) b.firstChild.appendChild(el('em', 'dyn', more));
      return b;
    };
    const add = (k, label) => {
      const b = P.button('chip pv-add dyn', P.icon('plus'), () => menu(ps, k, -1, b));
      b.appendChild(document.createTextNode(T(label)));
      return b;
    };
    const sec = (label, ...items) => {
      const d = el('div', 'pv-sec');
      d.append(P.label(label), ...items.filter(Boolean));
      body.appendChild(d);
    };
    sec(
      '分组依据',
      ...pv.rows.filter(ok).map((f, k) => pick('rows', k, f, k ? T('第 {n} 层级', { n: num(k + 1) }) : '')),
      add('rows', pv.rows.length ? '添加分组层级' : '选择列')
    );
    sec(
      '横向分列',
      ...pv.cols.filter(ok).map((f, k) => pick('cols', k, f)),
      pv.cols.length ? null : add('cols', '选择列（可选）')
    );
    sec(
      '汇总项',
      ...pv.vals.filter((v) => ok(v.f)).map((v, k) => pick('vals', k, v.f, aggName(v.agg))),
      add('vals', '添加汇总项')
    );
    const fl = (x) => (x.keep ? (x.keep.length === 1 ? x.keep[0] : T('{n} 项', { n: num(x.keep.length) })) : T('全部'));
    sec(
      '筛选条件',
      ...pv.filter.filter((x) => ok(x.f)).map((x, k) => pick('filter', k, x.f, fl(x))),
      add('filter', '添加筛选条件')
    );
    body.appendChild(
      P.toggle('pvSub', '在分组行显示小计', pv.subtotal, () => change(ps, (p) => void (p.subtotal = !p.subtotal)))
    );
    const row = el('div', 'side-row'),
      refresh = P.button(
        'btn soft dyn',
        null,
        () => {
          if (change(ps, () => {})) P.say(T('已根据「{name}」的最新数据刷新', { name: pv.src }));
        },
        'pvRefresh'
      );
    refresh.textContent = T('刷新数据');
    row.appendChild(refresh);
    body.appendChild(row);
  }
  // one menu per choice: which column, and for a value how it is worked out; i < 0 adds one
  function menu(ps, k, i, btn) {
    const pv = pivotOf(ps),
      F = fields(pv),
      list = pv[k],
      cur = i >= 0 ? list[i] : null;
    const names = (isNum) => F.filter((x) => x.num === isNum).map((x) => x.name);
    const items = [];
    const now = k === 'vals' || k === 'filter' ? cur && cur.f : cur;
    for (const n of k === 'vals' ? names(true) : names(false))
      items.push({ value: ['f', n], label: n, raw: true, on: now === n });
    if (k === 'vals' && cur) {
      items.push({ sep: true });
      for (const [a, n] of AGG) items.push({ value: ['agg', a], label: n, on: cur.agg === a });
    }
    if (k === 'filter' && cur) items.push({ sep: true }, { value: ['vals'], label: '筛选值…' });
    if (cur) {
      items.push({ sep: true });
      if (k === 'rows' && i > 0) items.push({ value: ['up'], label: '上移一层' });
      items.push({ value: ['rm'], label: '移除' });
    }
    ctx.shell.openPop(btn, items, ([what, x]) => {
      if (what === 'vals') return valuesMenu(ps, i, btn);
      change(ps, (p) => {
        const L = p[k],
          c = i >= 0 ? L[i] : null;
        if (what === 'f') {
          if (k === 'vals') {
            if (c) c.f = x;
            else L.push({ f: x, agg: 'sum' });
          } else if (k === 'filter') {
            if (c) Object.assign(c, { f: x, keep: null });
            else L.push({ f: x, keep: null });
          } else {
            // a column used as rows and as columns at once would say the same twice: it moves
            const other = k === 'rows' ? p.cols : p.rows,
              at = other.indexOf(x);
            if (at >= 0) other.splice(at, 1);
            const here = L.indexOf(x);
            if (i >= 0) {
              if (here >= 0 && here !== i) L.splice(here, 1);
              L[L.indexOf(c)] = x;
            } else if (here < 0) L.push(x);
          }
        } else if (what === 'agg') c.agg = x;
        else if (what === 'rm') L.splice(i, 1);
        else if (what === 'up') [L[i - 1], L[i]] = [L[i], L[i - 1]];
      });
    });
  }
  // a filter's values, ticked on and off
  function valuesMenu(ps, i, btn) {
    const pv = pivotOf(ps),
      x = pv.filter[i],
      s = sourceOf(pv),
      f = fields(pv).find((y) => y.name === x.f);
    if (!s || !f) return;
    const all = [];
    for (let r = pv.area.r + 1; r <= pv.area.r2; r++) {
      const t = keyAt(s, r, f.c);
      if (!all.includes(t)) all.push(t);
    }
    const keep = new Set(x.keep || all);
    ctx.shell.openPop(
      btn,
      [
        ...all.map((t) => ({ value: t, label: t || '（空白）', raw: !!t, on: keep.has(t) })),
        { sep: true },
        { value: null, label: '全选' },
      ],
      (t) => {
        if (t === null) return change(ps, (p) => void (p.filter[i].keep = null));
        if (keep.has(t)) keep.delete(t);
        else keep.add(t);
        if (!keep.size) return P.say(T('至少需保留一个汇总项'));
        change(ps, (p) => void (p.filter[i].keep = keep.size === all.length ? null : all.filter((v) => keep.has(v))));
      }
    );
  }

  // ---------- on the pivot sheet: a group's box opens and closes it, a filter's cell opens its values ----------
  ctx.stage.addEventListener(
    'pointerdown',
    (e) => {
      const ps = ctx.sheet(),
        pv = pivotOf(ps),
        cell = pv && e.target.closest && e.target.closest('.sh-c');
      if (!cell || e.button !== 0) return;
      const tog = [...cell.classList].find((k) => /^pv-[oc]\d$/.test(k)),
        fl = cell.classList.contains('pv-fl');
      if (!tog && !fl) return;
      const hit = ctx.grid.hitAt(e.clientX, e.clientY),
        r = ctx.fileRow(hit.d);
      if (tog) {
        // the box sits first in the cell, after its indent
        const x = e.clientX - cell.getBoundingClientRect().left,
          pad = parseFloat(getComputedStyle(cell).paddingLeft) || 0;
        if (x > pad + 18) return;
        e.preventDefault();
        e.stopPropagation();
        const id = (P.own(ps).pivotIds || {})[r];
        if (id != null) change(ps, (p) => void (p.open = { ...p.open, [id]: p.open[id] === false }));
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      const i = r;
      if (i < pv.filter.length) valuesMenu(ps, i, cell);
    },
    true
  );

  // ---------- Insert › 数据透视表 ----------
  function insertPivot() {
    if (!ctx.opened()) return;
    if (ctx.readOnly()) return ctx.refuse();
    const s = ctx.sheet();
    if (pivotOf(s)) return P.open('pivot');
    let a = P.fileBox();
    a = a.r1 === a.r2 && a.c1 === a.c2 ? P.around(s, a.r1, a.c1) : { r: a.r1, c: a.c1, r2: a.r2, c2: a.c2 };
    const pv = { src: s.name, area: a, rows: [], cols: [], vals: [], filter: [], subtotal: true, open: {} };
    const F = fields(pv);
    if (a.r2 <= a.r || !F.length) return P.say(T('请选择包含表头的数据区域后再插入数据透视表'));
    const word = F.find((x) => !x.num),
      n = F.find((x) => x.num && !x.date);
    if (word) pv.rows.push(word.name);
    if (n) pv.vals.push({ f: n.name, agg: 'sum' });
    const names = new Set(ctx.book().map((x) => x.name));
    let k = 1;
    while (names.has(T('透视表{n}', { n: k }))) k++;
    const ps = ctx.makeSheet(T('透视表{n}', { n: k }), []);
    P.own(ps).pivot = pv;
    const ok = P.bookStep([ps], () => {
      build(ps);
      ctx.book().push(ps);
      ctx.drawTabs();
      ctx.switchSheet(ctx.book().length - 1);
    });
    if (ok) P.open('pivot');
  }
  // a pivot sheet coming into view brings its panel, and a panel for another sheet goes
  const shown = P.sheetShown;
  P.sheetShown = () => {
    if (shown) shown();
    const s = ctx.sheet();
    if (s === P.pivotShown) return;
    P.pivotShown = s;
    if (pivotOf(s) && !P.panelOpen()) P.open('pivot');
    else if (!pivotOf(s) && P.isOn('pivot')) P.close('pivot');
  };
  P.draws.pivot = draw;
  hooks.insertPivot = insertPivot;
}
