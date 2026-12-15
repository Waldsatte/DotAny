// A Word table's borders and its cells' shading, set in the family's side panel. It is opened from the table's bar and
// works on the table the selection is in: which edges have a line, the line they all get (style, weight, colour), the
// one-click looks (every edge, the outside, the three-line table, none), and the fill of the selected cells or of the
// whole table; the line's colour and the fill may also be any colour (the family's custom colour). Each change is a step
// of its own to undo. docx-view.js turns them into the file's own markup.
import { Plugin } from 'prosemirror-state';
import { CellSelection, TableMap } from 'prosemirror-tables';
import { app, el, root, sound } from '@dotany/web/shared.js';
import { colourState, customColour } from '@dotany/web/colour-picker.js';
import { schema, COLOR_HEX, shadeCss } from './schema.js';
import { EDGE_KEYS, PLAIN_EDGE, PRESETS, presetOf, sameEdge } from './docx-view.js';
import { T } from './i18n.js';

const N = schema.nodes;
// the edges, by the keys docx-view.js gives them; hh is the rule under the first row
const EDGES = [
  ['t', '上框线'],
  ['b', '下框线'],
  ['l', '左框线'],
  ['r', '右框线'],
  ['ih', '内部横框线'],
  ['iv', '内部竖框线'],
  ['hh', '表头线'],
];
const LOOKS = [
  ['all', '所有框线'],
  ['box', '外侧框线'],
  ['three', '三线表'],
  ['none', '无框线'],
];
const LINES = [
  ['single', '单线'],
  ['double', '双线'],
  ['dashed', '虚线'],
  ['dotted', '点线'],
];
// a border's width in eighths of a point, as Word offers them: 0.5, 0.75, 1, 1.5 and 2.25 pt
const WEIGHTS = [4, 6, 8, 12, 18];
// the colours Text's words have, and the highlighter's for the fill, with Text's own light grey
const INKS = [
  ['auto', '墨黑（默认）', 'var(--text)'],
  [COLOR_HEX.gray, '石墨灰', 'var(--c-gray)'],
  [COLOR_HEX.red, '朱砂红', 'var(--c-red)'],
  [COLOR_HEX.blue, '群青蓝', 'var(--c-blue)'],
  [COLOR_HEX.green, '森林绿', 'var(--c-green)'],
];
const FILLS = [
  [null, '无底纹'],
  ['E2E0DA', '浅灰'],
  ['FFFF00', '荧光黄'],
  ['00FF00', '荧光绿'],
  ['00FFFF', '天青'],
  ['FF00FF', '品红'],
];

let panel = null,
  button = null,
  barButton = null,
  getView = () => null,
  // the line edges are given when they are turned on or the line is changed; it starts as the table's own
  pen = { ...PLAIN_EDGE },
  penFor = null,
  // the fill goes to the selected cells or to the whole table
  whole = false;
// the custom colours of the line and of the fill: whether each is open, and the last one made
const lineKeep = colourState(),
  fillKeep = colourState();

const isOpen = () => !!panel && panel.classList.contains('on');
const fits = () => app.kind === 'doc' && !root.classList.contains('code');

/** The table the selection is in, and where: { node, pos }, or null. */
function tableHere(state) {
  const $from = state.selection.$anchorCell || state.selection.$from;
  for (let d = $from.depth; d > 0; d--) {
    const n = $from.node(d);
    if (n.type === N.table) return { node: n, pos: $from.before(d) };
  }
  return null;
}
/** The cells the fill goes to, by position: the selected ones, the one with the caret, or every cell of the table. */
function cellsFor(state, t) {
  const map = TableMap.get(t.node),
    start = t.pos + 1;
  if (whole) return [...new Set(map.map)].map((p) => start + p);
  const sel = state.selection;
  if (sel instanceof CellSelection) {
    const out = [];
    sel.forEachCell((_, pos) => out.push(pos));
    return out;
  }
  const $from = sel.$from;
  for (let d = $from.depth; d > 0; d--) {
    const n = $from.node(d);
    if (n.type === N.table_cell || n.type === N.table_header) return [$from.before(d)];
  }
  return [];
}

/** The table's edges as the panel shows them: a line where the page draws one (a left-out edge draws Text's own). */
const lineAt = (attrs, k) => (k === 'hh' ? !!attrs.hh : (attrs.bd || {})[k] !== null);

function setBorders(next) {
  const v = getView(),
    t = v && tableHere(v.state);
  if (!t) return;
  const attrs = { ...t.node.attrs, bd: next.bd, hh: next.hh };
  if (sameBdAttrs(t.node.attrs, attrs)) return;
  v.dispatch(v.state.tr.setNodeMarkup(t.pos, null, attrs));
}
const sameBdAttrs = (a, b) =>
  EDGE_KEYS.every((k) => sameEdge((a.bd || {})[k], (b.bd || {})[k])) && sameEdge(a.hh || null, b.hh || null);

/** An edge turned on or off. */
function toggleEdge(k) {
  const v = getView(),
    t = v && tableHere(v.state);
  if (!t) return;
  const a = t.node.attrs,
    bd = { ...(a.bd || {}) };
  let hh = a.hh || null;
  if (k === 'hh') hh = hh ? null : { ...pen };
  else bd[k] = lineAt(a, k) ? null : { ...pen };
  setBorders({ bd, hh });
}
/** A new line for every edge that has one. */
function repen(change) {
  pen = { ...pen, ...change };
  const v = getView(),
    t = v && tableHere(v.state);
  if (!t) return draw();
  const a = t.node.attrs,
    bd = { ...(a.bd || {}) };
  for (const k of EDGE_KEYS) if (lineAt(a, k)) bd[k] = { ...pen };
  setBorders({ bd, hh: a.hh ? { ...pen } : null });
}
function look(name) {
  const next = PRESETS[name](pen);
  // the three-line table's own line is what the next edge gets
  if (name === 'three') pen = { ...next.bd.t };
  setBorders(next);
}
function fill(color) {
  const v = getView(),
    t = v && tableHere(v.state);
  if (!t) return;
  const tr = v.state.tr;
  for (const pos of cellsFor(v.state, t)) {
    const n = tr.doc.nodeAt(pos);
    if (n && (n.attrs.shd || null) !== color) tr.setNodeMarkup(pos, null, { ...n.attrs, shd: color });
  }
  if (tr.docChanged) v.dispatch(tr);
}

// ---------- drawing: the family's chips, Image's slider and swatches ----------
// The panel is made once (again when the language changes) and each change only presses other buttons, so the slider
// keeps its drag and the panel keeps its place. Each button knows how to tell whether it is pressed.
let made = false,
  marks = [],
  customs = [],
  weightInput = null,
  weightValue = null;
const pressable = (cls, text, pressed, pick) => {
  const b = el('button', cls, cls === 'chip' ? T(text) : '');
  b.type = 'button';
  b.addEventListener('mousedown', (e) => e.preventDefault());
  b.addEventListener('click', () => {
    sound();
    pick();
  });
  marks.push([b, pressed]);
  return b;
};
function chips(items, on, pick) {
  const box = el('div', 'chips');
  for (const [value, text] of items)
    box.appendChild(
      pressable(
        'chip',
        text,
        (s) => on(s, value),
        () => pick(value)
      )
    );
  return box;
}
/**
 * A row of swatches; with `custom`, the family's custom colour at its end and its box under the row. custom.now(state)
 * is the colour in use when it is none of the row's (RRGGBB, as the file has it), else null; custom.pick(RRGGBB) uses
 * one; custom.first is what the box shows before any.
 */
function swatches(items, on, pick, custom) {
  const row = el('div', 'sw-row');
  for (const [value, text, css] of items) {
    const b = pressable(
      'swatch',
      text,
      (s) => on(s, value),
      () => pick(value)
    );
    b.style.setProperty('--c', css);
    // named for screen readers only, as Image's are: the family's tooltip (data-tip) is drawn in ::after, which is
    // the swatch's ring
    b.setAttribute('aria-label', T(text));
    row.appendChild(b);
  }
  if (!custom) return row;
  const c = customColour({
    state: custom.state,
    id: custom.id,
    holdKeys: true,
    pick: (hex) => custom.pick(hex.slice(1)),
  });
  c.setFrom(custom.state.colour || '#' + custom.first);
  marks.push([c.more, (s) => !!custom.now(s)]);
  customs.push([c, custom.now]);
  row.appendChild(c.more);
  const wrap = el('div', 'sw-wrap');
  wrap.append(row, c.box);
  return wrap;
}
// the colours of the row, to tell a custom one from them
const INK_VALUES = INKS.map(([c]) => c),
  FILL_VALUES = FILLS.map(([c]) => c);
function weightSlider() {
  const w = el('label', 'slide'),
    top = el('span', 'slide-top'),
    i = document.createElement('input');
  weightValue = el('span');
  top.append(el('b', '', T('粗细')), weightValue);
  i.type = 'range';
  i.min = 0;
  i.max = WEIGHTS.length - 1;
  i.setAttribute('aria-label', T('粗细'));
  i.addEventListener('input', () => {
    paintWeight();
    repen({ sz: WEIGHTS[i.value] });
  });
  w.append(top, i);
  weightInput = i;
  return w;
}
function paintWeight() {
  const i = weightInput;
  i.style.setProperty('--a', '0%');
  i.style.setProperty('--b', (i.value / i.max) * 100 + '%');
  weightValue.textContent = T('{n} 磅', { n: WEIGHTS[i.value] / 8 });
}
const group = (...kids) => {
  const g = el('div');
  g.append(...kids);
  return g;
};
function build() {
  marks = [];
  customs = [];
  const label = (t) => el('span', 'side-label', T(t)),
    body = el('div', 'side-body');
  body.append(
    group(
      label('预设'),
      chips(LOOKS, (s, k) => k === s.preset, look)
    ),
    group(
      label('框线'),
      chips(EDGES, (s, k) => lineAt(s.attrs, k), toggleEdge)
    ),
    group(
      label('线型'),
      chips(
        LINES,
        (s, v) => v === pen.v,
        (v) => repen({ v })
      )
    ),
    weightSlider(),
    group(
      label('颜色'),
      swatches(
        INKS,
        (s, c) => c === pen.c,
        (c) => repen({ c }),
        {
          state: lineKeep,
          id: 'tblLine',
          first: '000000',
          now: () => (INK_VALUES.includes(pen.c) ? null : pen.c),
          pick: (c) => repen({ c }),
        }
      )
    ),
    group(
      label('底纹'),
      chips(
        [
          [false, '所选单元格'],
          [true, '整个表格'],
        ],
        (s, w) => w === whole,
        (w) => {
          whole = w;
          draw();
        }
      ),
      swatches(
        FILLS.map(([c, text]) => [c, text, shadeCss(c) || 'var(--bg)']),
        (s, c) => c === s.shd,
        fill,
        {
          state: fillKeep,
          id: 'tblFill',
          first: 'FFFFFF',
          now: (s) => (typeof s.shd === 'string' && !FILL_VALUES.includes(s.shd) ? s.shd : null),
          pick: fill,
        }
      )
    )
  );
  panel.replaceChildren(el('h3', '', T('边框与底纹')), body);
}

function draw() {
  const v = getView();
  if (!isOpen() || !v) return;
  const t = tableHere(v.state);
  if (!t) return;
  const attrs = t.node.attrs;
  // a table met for the first time lends its own line to the pen
  const which = attrs.tid || 'at ' + t.pos;
  if (penFor !== which) {
    penFor = which;
    const own = [...EDGE_KEYS.map((k) => (attrs.bd || {})[k]), attrs.hh].find((e) => e);
    if (own) pen = { v: LINES.some(([s]) => s === own.v) ? own.v : 'single', sz: own.sz, c: own.c };
  }
  const cells = cellsFor(v.state, t).map((p) => v.state.doc.nodeAt(p)),
    first = cells.length ? cells[0].attrs.shd || null : undefined;
  const state = {
    attrs,
    preset: presetOf(attrs.bd, attrs.hh),
    // the fill the cells have, when they all have the same one
    shd: cells.every((c) => (c.attrs.shd || null) === first) ? first : undefined,
  };
  if (!made) {
    made = true;
    build();
  }
  for (const [b, pressed] of marks) {
    const on = String(!!pressed(state));
    if (b.getAttribute('aria-pressed') !== on) b.setAttribute('aria-pressed', on);
  }
  // a custom colour the table already has is the one the ring shows
  for (const [c, now] of customs) {
    const v = now(state);
    if (v) c.sync('#' + v.toUpperCase());
  }
  if (document.activeElement !== weightInput) {
    const at = WEIGHTS.findIndex((s) => s >= pen.sz);
    weightInput.value = at < 0 ? WEIGHTS.length - 1 : at;
  }
  paintWeight();
}

/** Closes the panel when the selection leaves the table, and redraws it as the table changes. */
export const tableFormatPlugin = new Plugin({
  view: () => ({
    update(v, prev) {
      if (!isOpen()) return;
      if (!tableHere(v.state) || !fits()) return close();
      if (v.state.doc !== prev.doc || !v.state.selection.eq(prev.selection)) draw();
    },
  }),
});

function close() {
  if (!isOpen()) return;
  panel.classList.remove('on');
  button.setAttribute('aria-pressed', 'false');
}

/** The panel, made once: the family's side panel, opened from the table's bar rather than the top bar. */
export function createTableFormat(opts) {
  getView = opts.getView;
  panel = opts.shell.sidePanel('tblfmt', 'table', '边框与底纹');
  panel.classList.add('tblfmt');
  button = document.getElementById('tblfmtBtn');
  // the page makes room for the panel while it is open
  new MutationObserver(() => {
    const on = isOpen();
    root.classList.toggle('tblfmt-open', on);
    if (barButton) barButton.setAttribute('aria-pressed', String(on));
    if (on) {
      penFor = null;
      draw();
    }
  }).observe(panel, { attributes: true, attributeFilter: ['class'] });
  // a file that is not Word keeps no borders: the panel closes with it
  new MutationObserver(() => {
    if (isOpen() && !fits()) close();
  }).observe(root, { attributes: true, attributeFilter: ['class'] });
  return {
    /** Opens or closes the panel, from the table bar's button. */
    toggle(b) {
      barButton = b;
      const v = getView();
      if (!isOpen() && !(v && tableHere(v.state))) return;
      button.click();
    },
    /** The panel in the language just chosen. */
    relabel() {
      made = false;
      draw();
    },
  };
}
