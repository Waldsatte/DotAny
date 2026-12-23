// The conditional formats panel: a look (data bars, colour scale, icons, highlight) for the selected cells, the rule of
// a highlight and its colour, every rule of the sheet with a button to take it away. A new look for cells replaces
// what they had; the rest of each old rule stays. Rules live in s.cf (see the model in xlsx.js).
import { el } from '@dotany/web/shared.js';
import { T } from '@dotany/web/i18n.js';
import { colName } from '../sheet.js';
import { snapLayers, restoreLayers, touch } from '../layers.js';
import { minus } from './model.js';
import { hooks } from '../hooks.js';

export const CF_SW = ['#63BE7B', '#5B9BD5', '#F6D860', '#E06C2E', '#C0392B', '#8E4FC8'];
const CF_NAME = { bar: '数据条', scale: '色阶', icon: '图标集', hi: '突出显示' };
const CF_OPS = [
  ['gt', '大于'],
  ['lt', '小于'],
  ['eq', '等于'],
  ['ne', '不等于'],
];
const opName = (op) => {
  const o = CF_OPS.find((x) => x[0] === op);
  return o ? T(o[1]) : '';
};
// colour a mixed with white: a highlight's fill as Excel's light fills look
function light(hex, t = 0.7) {
  const n = parseInt(String(hex).slice(1), 16),
    ch = (v) => Math.round(v + (255 - v) * t);
  return (
    '#'
    + [n >> 16, (n >> 8) & 255, n & 255]
      .map((v) => ch(v).toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  );
}
const rangeText = (g) =>
  colName(g.c) + (g.r + 1) + (g.r === g.r2 && g.c === g.c2 ? '' : ':' + colName(g.c2) + (g.r2 + 1));
const overlaps = (a, b) => !(b.r > a.r2 || b.r2 < a.r || b.c > a.c2 || b.c2 < a.c);

export function setupCF(P) {
  const { ctx } = P;
  const boxRange = () => {
    const b = P.fileBox();
    return { r: b.r1, c: b.c1, r2: b.r2, c2: b.c2 };
  };
  // the rule the selected cells show now: the first that covers the top-left one
  const current = (s, g) =>
    (s.cf || []).find((k) => k.ranges.some((x) => overlaps(x, { r: g.r, c: g.c, r2: g.r, c2: g.c })));
  // the selected cells take the rule make(old) as their own, and leave every other rule
  function setRule(make) {
    const s = ctx.sheet(),
      g = boxRange(),
      old = current(s, g);
    P.layerStep(s, ['cf'], () => {
      const rule = make(old, g);
      s.cf = (s.cf || [])
        .map((k) => (k.ranges.some((x) => overlaps(x, g)) ? { ...k, ranges: k.ranges.flatMap((x) => minus(x, g)) } : k))
        .filter((k) => k.ranges.length);
      if (rule) s.cf.push({ ...rule, ranges: [g] });
    });
  }
  // the average of the numbers in a range, to start a highlight from something it already marks
  function average(s, g) {
    let t = 0,
      n = 0;
    for (let r = g.r; r <= g.r2; r++)
      for (let c = g.c; c <= g.c2; c++) {
        try {
          const v = ctx.value(s, r, c);
          if (typeof v === 'number') {
            t += v;
            n++;
          }
        } catch {
          /* an error counts for nothing */
        }
      }
    return n ? String(Math.round(t / n)) : '';
  }
  const make = (k, old, g) => {
    const s = ctx.sheet(),
      color = (old && old.color) || '#63BE7B';
    if (k === 'bar') return { type: 'bar', color };
    if (k === 'scale') return { type: 'scale', colors: ['#F8696B', '#FFEB84', '#63BE7B'] };
    if (k === 'icon') return { type: 'icon', icons: '3Arrows' };
    const c = old && old.type === 'hi' && old.color ? old.color : '#E06C2E';
    return { type: 'hi', op: 'gt', value: average(s, g), color: c, style: { fill: light(c) } };
  };

  function draw(side) {
    const s = ctx.sheet(),
      g = boxRange(),
      cur = current(s, g),
      body = P.frame(side, '条件格式');
    // where
    const fld = el('div', 'fld'),
      lab = P.label('应用于'),
      line = el('div', 'uline');
    lab.style.margin = '0';
    line.innerHTML = '<span class="tk r0"></span>';
    line.firstChild.textContent = rangeText(g);
    fld.append(lab, line);
    body.appendChild(fld);
    // the look
    const looks = el('div'),
      chips = el('div', 'chips two');
    for (const [k, n] of Object.entries(CF_NAME)) {
      const b = P.button('chip dyn', null, () => setRule((old) => make(k, old, g)));
      b.textContent = T(n);
      b.setAttribute('aria-pressed', String(!!cur && cur.type === k));
      chips.appendChild(b);
    }
    looks.append(P.label('样式'), chips);
    body.appendChild(looks);
    // a highlight's rule: what it compares with and how
    if (cur && cur.type === 'hi' && CF_OPS.some((o) => o[0] === cur.op)) {
      const wrap = el('div'),
        cond = el('div', 'cf-cond');
      const op = P.button('btn soft sh-colbtn', '<span></span>' + P.icon('chevron'), () =>
        ctx.shell.openPop(
          op,
          CF_OPS.map(([k, n]) => ({ value: k, label: n, on: cur.op === k })),
          (k) => setRule((old) => ({ ...old, op: k }))
        )
      );
      op.firstChild.textContent = opName(cur.op);
      op.id = 'cfOp';
      const fi = el('span', 'fi side-in'),
        input = document.createElement('input');
      input.id = 'cfVal';
      input.value = cur.value ?? '';
      input.spellcheck = false;
      input.autocomplete = 'off';
      input.setAttribute('aria-label', T('比较值'));
      fi.appendChild(input);
      cond.append(op, fi);
      wrap.append(P.label('规则'), cond);
      body.appendChild(wrap);
      // the sheet follows while typing; the whole value is one step to undo
      let before = null;
      input.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key !== 'Enter' || e.isComposing) return;
        // leaving the field gives the keys back to the grid's own: without this the line break Enter types lands there,
        // over what the selected cell holds
        e.preventDefault();
        input.blur();
      });
      input.addEventListener('input', () => {
        if (ctx.readOnly()) return;
        if (!before) before = snapLayers(s);
        const v = input.value.trim();
        s.cf = s.cf.map((k) =>
          k === cur || (k.type === 'hi' && k.ranges.some((x) => overlaps(x, g))) ? { ...k, value: v } : k
        );
        cur.value = v;
        touch(s, 'cf');
        ctx.grid.invalidate();
        ctx.layout();
      });
      input.addEventListener('blur', () => {
        if (!before) return;
        const b0 = before,
          after = snapLayers(s);
        before = null;
        const put = (o) => {
          restoreLayers(s, o);
          touch(s, 'cf');
        };
        ctx.pushHist({ layer: { undo: () => put(b0), redo: () => put(after) } });
      });
    }
    // the colour of a bar or a highlight
    if (cur && (cur.type === 'bar' || cur.type === 'hi')) {
      const wrap = el('div'),
        row = el('div', 'sw-row');
      for (const c of CF_SW) {
        const b = P.button('swatch', null, () =>
          setRule((old) => ({
            ...old,
            color: c,
            ...(old.type === 'hi' ? { style: { ...(old.style || {}), fill: light(c) } } : {}),
          }))
        );
        b.style.setProperty('--c', c);
        b.setAttribute('aria-label', c);
        b.setAttribute('aria-pressed', String((cur.color || '').toUpperCase() === c));
        row.appendChild(b);
      }
      wrap.append(P.label('颜色'), row);
      body.appendChild(wrap);
    }
    // every rule of the sheet
    const all = el('div'),
      list = el('div', 'cf-list');
    (s.cf || []).forEach((k, i) => {
      const r = el('div', 'cf-rule'),
        go = P.button('opt', null, () => {
          const x = k.ranges[0];
          P.selectFile(x.r, x.c, x.r2, x.c2);
          P.draw('cf');
        });
      if (k.type === 'bar' || k.type === 'hi') {
        const dot = el('i', 'dot');
        // a rule read from a file may carry only its fill, or its colour scale's colours
        const shade =
          k.color
          || (k.style && (k.style.fill || (k.style.font && k.style.font.color)))
          || (k.colors && k.colors[k.colors.length - 1]);
        if (shade) dot.style.setProperty('--c', shade);
        else dot.style.setProperty('--c', 'var(--muted)');
        go.appendChild(dot);
      }
      const name = CF_NAME[k.type] ? T(CF_NAME[k.type]) : T('其他规则');
      const what =
        k.type === 'hi' && CF_OPS.some((o) => o[0] === k.op) ? ' ' + opName(k.op) + ' ' + (k.value ?? '') : '';
      go.appendChild(el('span', '', name + what + ' · ' + k.ranges.map(rangeText).join(', ')));
      const rm = P.button('tb', P.icon('trash-2'), () => P.layerStep(s, ['cf'], () => void s.cf.splice(i, 1)));
      rm.dataset.tip = T('删除规则');
      rm.setAttribute('aria-label', T('删除规则'));
      r.append(go, rm);
      list.appendChild(r);
    });
    if (!list.children.length) list.appendChild(el('span', 'cf-none dyn', T('暂无规则')));
    all.append(P.label('当前工作表规则'), list);
    body.appendChild(all);
    const row = el('div', 'side-row'),
      clear = P.button('btn soft dyn', null, () => setRule(() => null), 'cfClear');
    clear.textContent = T('清除所选区域的规则');
    row.appendChild(clear);
    body.appendChild(row);
  }
  P.draws.cf = draw;
  // the selection moved: the panel shows the rule of the cells picked now
  const was = P.selected;
  P.selected = () => {
    if (was) was();
    if (P.isOn('cf')) P.draw('cf');
  };
  hooks.openCF = () => {
    if (P.isOn('cf')) P.close('cf');
    else P.open('cf');
  };
}
