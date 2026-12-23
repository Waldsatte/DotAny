// The chart panel and Insert › 图表: a chart made from the selected cells, its type, the cells it reads (picked again on
// the sheet, Ctrl adding a block), its title, legend, colour, data labels, gridlines, rows and columns swapped, and a
// sheet of its own. The chart is the picked object's model (o.chart: { type, title, legend, labels, grid, series }).
import { el } from '@dotany/web/shared.js';
import { T } from '@dotany/web/i18n.js';
import { keyLabel, os } from '@dotany/web/keys.js';
import { swatchRow, colourState } from '@dotany/web/colour-picker.js';
import { colName } from '../sheet.js';
import { CHART_COLORS, chartData } from '../grid/chart.js';
import { seriesFrom, areasOf } from './model.js';
import { colourise } from '../typing.js';
import { snapLayers, restoreLayers, touch } from '../layers.js';
import { hooks } from '../hooks.js';

export const CHART_TYPES = [
  ['combo', 'chart-column', '组合图'],
  ['column', 'chart-column', '柱形图'],
  ['bar', 'chart-bar', '条形图'],
  ['line', 'chart-line', '折线图'],
  ['area', 'chart-area', '面积图'],
  ['pie', 'chart-pie', '饼图'],
];
const areaText = (a) =>
  colName(a.c) + (a.r + 1) + (a.r === a.r2 && a.c === a.c2 ? '' : ':' + colName(a.c2) + (a.r2 + 1));

export function setupChart(P) {
  const { ctx } = P;
  const cp = colourState();
  let picking = null; // { id } while the cells are being picked again on the sheet
  const read = (ref) => ctx.readRef(ref);
  const chartObj = () => {
    const o = P.pickedObj();
    return o && o.kind === 'chart' ? o : null;
  };
  const sheetNamed = (name) => ctx.book().find((x) => x.name === name);
  // one change to the picked chart's model, as one step
  const edit = (change) => {
    const o = chartObj();
    if (!o) return false;
    return P.editObj(ctx.sheet(), o.id, (x) => {
      x.chart = { ...x.chart, series: (x.chart.series || []).map((y) => ({ ...y })) };
      return change(x.chart, x);
    });
  };
  function setType(k) {
    edit((m) => {
      if (m.type === k) return false;
      m.type = k;
      // a combination: columns, the rest as lines
      m.series.forEach((x, i) => {
        if (k === 'combo') x.type = i ? 'line' : 'column';
        else delete x.type;
      });
    });
  }
  hooks.chartTypeMenu = (btn) =>
    ctx.shell.openPop(
      btn,
      CHART_TYPES.map(([k, , n]) => ({ value: k, label: n, on: chartObj() && chartObj().chart.type === k })),
      (k) => setType(k)
    );

  // ---------- the cells it reads, picked on the sheet ----------
  const pickedAreas = () => {
    const list = hooks.ranges ? hooks.ranges() : [ctx.box()];
    return list.map((b) => {
      const r1 = Math.min(b.r1 ?? b.r, b.r2),
        r2 = Math.max(b.r1 ?? b.r, b.r2),
        c1 = Math.min(b.c1 ?? b.c, b.c2),
        c2 = Math.max(b.c1 ?? b.c, b.c2);
      return { r: ctx.fileRow(r1), c: c1, r2: ctx.fileRow(r2), c2 };
    });
  };
  function startPick() {
    const o = chartObj();
    if (!o) return;
    const { sheet, areas } = areasOf(o.chart),
      home = sheet && sheetNamed(sheet);
    picking = { id: o.id, sheet: ctx.sheet() };
    if (home && home !== ctx.sheet()) ctx.switchSheet(ctx.book().indexOf(home));
    if (areas[0]) P.selectFile(areas[0].r, areas[0].c, areas[0].r2, areas[0].c2);
    P.draw('chart');
  }
  function endPick(keep) {
    if (!picking) return;
    const p = picking;
    picking = null;
    const back = () => {
      if (ctx.sheet() !== p.sheet && ctx.book().includes(p.sheet)) ctx.switchSheet(ctx.book().indexOf(p.sheet));
      P.pick(p.id);
    };
    if (keep) {
      const src = ctx.sheet(),
        areas = pickedAreas(),
        o = (p.sheet.objs || []).find((x) => String(x.id) === String(p.id));
      const series = o ? seriesFrom(src, areas, false, ctx.text, ctx.value) : [];
      const model = o && {
        ...o.chart,
        series: series.map((x, i) => ({ ...x, color: (o.chart.series[i] || {}).color })),
      };
      back();
      if (!model || !series.length || !chartData(model, read)) P.say(T('所选区域不含数值，图表未更改'));
      else if (edit((m) => void (m.series = model.series.map(({ color, ...x }) => (color ? { ...x, color } : x)))))
        P.say(T('已更新图表数据区域'));
    } else back();
    P.draw('chart');
  }
  P.closed.chart = () => picking && endPick(false);
  P.chartPicking = () => !!picking;
  window.addEventListener(
    'keydown',
    (e) => {
      if (!picking || (e.key !== 'Enter' && e.key !== 'Escape')) return;
      e.preventDefault();
      e.stopPropagation();
      endPick(e.key === 'Enter');
    },
    true
  );

  // ---------- the panel ----------
  function draw(side) {
    const o = chartObj();
    // while the chart moves between sheets it is on neither for a moment: the panel stays
    if (!o && moving) return;
    if (!o && !picking) {
      P.close('chart');
      return;
    }
    const m = o
      ? o.chart
      : (sheetNamed(picking.sheet.name) || picking.sheet).objs.find((x) => String(x.id) === String(picking.id)).chart;
    const body = P.frame(side, '图表');
    // the type
    const tw = el('div'),
      chips = el('div', 'chips two');
    for (const [k, ic, n] of CHART_TYPES) {
      const b = P.button('chip dyn', P.icon(ic), () => setType(k));
      b.appendChild(document.createTextNode(T(n)));
      b.setAttribute('aria-pressed', String(m.type === k));
      chips.appendChild(b);
    }
    tw.append(P.label('类型'), chips);
    body.appendChild(tw);
    // the cells it reads
    const fld = el('div', 'fld'),
      lab = P.label('数据区域');
    lab.style.margin = '0';
    const got = areasOf(m),
      areas = picking ? pickedAreas() : got.areas,
      where = (picking ? ctx.sheet() && ctx.sheet().name : got.sheet) || '',
      // a sheet name with spaces or signs in quotes, as a formula writes it
      onSheet = where ? (/^[\p{L}\p{N}_.]+$/u.test(where) ? where : "'" + where.replace(/'/g, "''") + "'") + '!' : '';
    const range = P.button(
      'uline ch-range' + (picking ? ' pick' : ''),
      null,
      () => (picking ? endPick(true) : startPick()),
      'chRange'
    );
    range.dataset.tip = T('点按后在工作表中重新拖选');
    range.innerHTML = colourise('=' + areas.map((a) => onSheet + areaText(a)).join(', ')).replace(
      /^(<span class="tk op">=<\/span>|=)/,
      ''
    );
    fld.append(lab, range);
    if (picking) {
      const pk = el(
          'div',
          'ch-pick dyn',
          T(
            os({
              windows: '在工作表中拖选数据区域；按住 Ctrl 可加选其他区域。',
              mac: '在工作表中拖选数据区域；按住 ⌘ 可加选其他区域。',
            })
          )
        ),
        row = el('div', 'side-row'),
        no = P.button('btn soft dyn', null, () => endPick(false), 'chPickNo'),
        ok = P.button('btn soft dyn', null, () => endPick(true), 'chPickOk');
      no.textContent = T('取消');
      ok.textContent = T('确定') + ' · ' + keyLabel('Enter');
      row.append(no, ok);
      pk.appendChild(row);
      fld.appendChild(pk);
    }
    body.appendChild(fld);
    // the title, typed: the chart follows, and the whole title is one step to undo
    const tf = el('div', 'fld'),
      tl = P.label('标题'),
      fi = el('span', 'fi side-in'),
      input = document.createElement('input');
    tl.style.margin = '0';
    input.id = 'chTitle';
    input.value = m.title || '';
    input.spellcheck = false;
    fi.appendChild(input);
    tf.append(tl, fi);
    body.appendChild(tf);
    live(input, 'input', (c) => (c.title = input.value));
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key !== 'Enter' || e.isComposing) return;
      // leaving the field gives the keys back to the grid's own: without this the line break Enter types lands there,
      // over what the selected cell holds
      e.preventDefault();
      input.blur();
    });
    // the legend
    const lw = el('div');
    lw.append(
      P.label('图例'),
      P.seg(
        [
          ['none', '无'],
          ['top', '上方'],
          ['bottom', '下方'],
        ],
        m.legend === 'right' ? 'bottom' : m.legend || 'bottom',
        (k) => edit((c) => void (c.legend = k)),
        'chLegend'
      )
    );
    body.appendChild(lw);
    // the colour of the first series (the only one of most charts)
    const first = (m.series || [])[0] || {},
      cur = (first.color || CHART_COLORS[0]).toUpperCase();
    const cw = el('div');
    let before = null;
    cw.append(
      P.label('颜色'),
      swatchRow({
        colours: CHART_COLORS,
        cur,
        state: cp,
        id: 'chColor',
        holdKeys: true,
        pick: (c, final) => {
          const o2 = chartObj();
          if (!o2 || ctx.readOnly()) return;
          const s = ctx.sheet();
          if (!before) before = snapLayers(s);
          o2.chart = { ...o2.chart, series: o2.chart.series.map((x, i) => (i ? x : { ...x, color: c })) };
          touch(s, 'objs');
          P.redrawObjects();
          if (final) {
            const b0 = before,
              after = snapLayers(s);
            before = null;
            const put = (x) => restoreLayers(s, x);
            ctx.pushHist({ layer: { undo: () => put(b0), redo: () => put(after) } });
          }
        },
      })
    );
    body.appendChild(cw);
    // data labels, gridlines
    const tg = el('div');
    tg.style.display = 'grid';
    tg.style.gap = '10px';
    const grid = P.toggle('chGrid', '网格线', m.grid !== false, () => edit((c) => void (c.grid = c.grid === false)));
    grid.hidden = m.type === 'pie';
    tg.append(
      P.toggle('chLabels', '数据标签', !!m.labels, () => edit((c) => void (c.labels = !c.labels))),
      grid
    );
    body.appendChild(tg);
    // rows and columns swapped; a sheet of its own
    const row = el('div', 'side-row'),
      swap = P.button('btn soft dyn', null, () => swapRows(), 'chSwap'),
      home = o && P.own(ctx.sheet()).chartHome,
      move = P.button('btn soft dyn', null, () => moveChart(), 'chMove');
    swap.textContent = T('切换行列');
    move.textContent = home ? T('移回「{name}」', { name: home }) : T('移至新工作表');
    row.append(swap, move);
    body.appendChild(row);
  }
  // a field the chart follows while typing: one step to undo when it is left
  function live(input, ev, set) {
    let before = null,
      s = null;
    input.addEventListener(ev, () => {
      const o = chartObj();
      if (!o || ctx.readOnly()) return;
      s = ctx.sheet();
      if (!before) before = snapLayers(s);
      o.chart = { ...o.chart };
      set(o.chart);
      touch(s, 'objs');
      P.redrawObjects();
    });
    input.addEventListener('blur', () => {
      if (!before) return;
      const b0 = before,
        after = snapLayers(s),
        sh = s;
      before = null;
      ctx.pushHist({ layer: { undo: () => restoreLayers(sh, b0), redo: () => restoreLayers(sh, after) } });
    });
  }
  // money and percentages swapped into one series each would share an axis and say nothing
  function swapRows() {
    const o = chartObj();
    if (!o) return;
    const d = chartData(o.chart, read),
      { sheet, areas } = areasOf(o.chart),
      src = sheet && sheetNamed(sheet);
    if (d && d.series.some((x) => x.ratio) && !d.series.every((x) => x.ratio))
      return P.say(T('数据区域同时包含金额与百分比，量级差异过大，无法切换行列；请先在「数据区域」中仅选同类数值列'));
    if (!src || !areas.length) return;
    const byRows = !P.own(src).byRows?.[o.id];
    const series = seriesFrom(src, areas, byRows, ctx.text, ctx.value);
    if (!series.length) return;
    if (edit((c) => void (c.series = series))) {
      const own = P.own(src);
      own.byRows = { ...(own.byRows || {}), [o.id]: byRows };
      P.say(T(byRows ? '已切换行列' : '已恢复原行列方向'));
    }
  }
  // to a sheet of its own (a new sheet with only the chart), and back to the sheet it came from
  let moving = false;
  function moveChart() {
    moving = true;
    try {
      moveChartNow();
    } finally {
      moving = false;
    }
  }
  function moveChartNow() {
    const s = ctx.sheet(),
      o = chartObj();
    if (!o) return;
    const back = P.own(s).chartHome;
    if (back) {
      const dst = sheetNamed(back);
      if (!dst) return;
      const was = P.own(s).chartFrom || null;
      const empty = !s.rows.some((r) => r && r.some((x) => x !== '' && x != null)) && (s.objs || []).length === 1;
      const ok = P.bookStep([s, dst], () => {
        const moved = { ...o, ...(was || {}) };
        if (!was) delete moved.to;
        s.objs = s.objs.filter((x) => x !== o);
        dst.objs = [...(dst.objs || []), moved];
        touch(s, 'objs');
        touch(dst, 'objs');
        delete P.own(s).chartHome;
        if (empty) ctx.book().splice(ctx.book().indexOf(s), 1);
        ctx.drawTabs();
        ctx.switchSheet(ctx.book().indexOf(dst));
      });
      if (ok) {
        P.pick(o.id);
        P.say(T('图表已移回「{name}」', { name: back }));
        P.draw('chart');
      }
      return;
    }
    const names = new Set(ctx.book().map((x) => x.name));
    let n = 1;
    while (names.has(T('图表{n}', { n }))) n++;
    const name = T('图表{n}', { n });
    const ns = ctx.makeSheet(name, []);
    const ok = P.bookStep([s, ns], () => {
      s.objs = s.objs.filter((x) => x !== o);
      touch(s, 'objs');
      ctx.book().push(ns);
      ctx.drawTabs();
      ctx.switchSheet(ctx.book().length - 1);
      const moved = { ...o };
      P.placeAt(moved, { x: ctx.grid.colLeft(0) + 12, y: ctx.grid.rowTop(0) + 12, w: 720, h: 420 });
      ns.objs = [moved];
      P.own(ns).chartHome = s.name;
      P.own(ns).chartFrom = { from: o.from, to: o.to, w: o.w, h: o.h };
    });
    if (ok) {
      P.pick(o.id);
      P.say(T('图表已移至新工作表「{name}」', { name }));
      P.draw('chart');
    }
  }

  // ---------- Insert › 图表 ----------
  function insertChart(type = 'column') {
    if (!ctx.opened()) return;
    if (ctx.readOnly()) return ctx.refuse();
    const s = ctx.sheet();
    let areas = pickedAreas();
    // one cell: the table around it, as Excel takes it
    if (areas.length === 1 && areas[0].r === areas[0].r2 && areas[0].c === areas[0].c2)
      areas = [P.around(s, areas[0].r, areas[0].c)];
    const series = seriesFrom(s, areas, false, ctx.text, ctx.value);
    const chart = { type, title: T('图表标题'), legend: 'bottom', labels: false, grid: true, series };
    if (type === 'combo') series.forEach((x, i) => (x.type = i ? 'line' : 'column'));
    if (!series.length || !chartData(chart, read)) return P.say(T('所选区域不含数值，图表未更改'));
    const a = areas[0],
      top = P.objBox({ from: { r: a.r, c: a.c2 + 2, dx: 0, dy: 0 } }, s) || { x: 0, y: 0 };
    const o = { id: P.newId(), kind: 'chart', chart };
    P.placeAt(o, { x: top.x, y: top.y, w: 480, h: 288 });
    if (P.objStep(s, () => void (s.objs = [...(s.objs || []), o]))) {
      P.pick(o.id);
      P.open('chart');
    }
  }
  P.draws.chart = draw;
  const was = P.selected;
  P.selected = () => {
    if (was) was();
    if (picking && P.isOn('chart')) P.draw('chart');
  };
  hooks.insertChart = insertChart;
}
