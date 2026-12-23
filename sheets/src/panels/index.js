// The side panels beside the sheet (filter, conditional formats, comments, charts, pivot tables, information), the
// one-line card for a cell's link or list of choices, and the objects over the sheet (pictures, shapes, charts).
//
// Each panel is one of the family's side panels (shell.sidePanel), so the shell closes it with the others and, going
// from one panel to the next, keeps the glass and eases it to the new height (cfg.sideMorph). Panels with no button
// of their own in the top bar keep theirs hidden and are opened through it. A panel drawn again in place (a style
// picked, a rule added) eases its height and fades in only the parts that were not there before (`soft`).
//
// Every change goes into the window's history as one step, and marks what it changed on the sheet (layers.js
// `touch`), so saving writes it into the workbook.
import { el, reduce, sound, icon } from '@dotany/web/shared.js';
import { T } from '@dotany/web/i18n.js';
import { modKey } from '@dotany/web/keys.js';
import { snapLayers, restoreLayers, touch } from '../layers.js';
import { totalsRow } from './model.js';
import { hooks } from '../hooks.js';
import { setupFilter } from './filter.js';
import { setupLineCard } from './linecard.js';
import { setupComments } from './comments.js';
import { setupCF } from './cf.js';
import { setupObjects } from './objects.js';
import { setupChart } from './chart.js';
import { setupPivot } from './pivot.js';

const MOVE = { duration: 240, easing: 'cubic-bezier(.2, .7, .2, 1)' };
// the parts of a panel that come and go one by one when it is drawn again in place
const SOFT_ITEMS = '.cf-rule, .pv-sec > *, .sh-val, .cmt-card, .info-list > div, .fl-sum';

/**
 * ctx: the window's own functions the panels use (main.js): shell, stage, grid, sheet(), book(), at(), opened(),
 * readOnly(), refuse(), sel(), box(), select(r, c, r2, c2), fileRow(d), dataRows(s), frozenRows(s), colCount(s),
 * text(s, r, c) (what a cell shows), value(s, r, c) (its value; throws for an error), pushHist(entry), afterChange(),
 * renderPanels(), layout(), switchSheet(i), drawTabs(), makeSheet(name, rows), syncPads(), say(text), filterSide,
 * filterBtn, infoSide, infoBtn, editing() (a cell is being typed in), readRef(ref).
 */
export function initPanels(ctx) {
  const P = { ctx, sides: {}, draws: {} };
  // ---------- the panels without a button of their own ----------
  for (const [name, iconName, label] of [
    ['cf', 'palette', '条件格式'],
    ['notes', 'message-square-plus', '批注'],
    ['chart', 'chart-column', '图表'],
    ['pivot', 'table-2', '数据透视表'],
  ]) {
    const side = ctx.shell.sidePanel(name + 'Panel', iconName, label),
      btn = document.getElementById(name + 'PanelBtn');
    side.classList.add('right');
    btn.hidden = true;
    P.sides[name] = { side, btn };
  }
  P.sides.filter = { side: ctx.filterSide, btn: ctx.filterBtn };
  P.sides.info = { side: ctx.infoSide, btn: ctx.infoBtn };
  P.sides.notes.side.classList.add('cmts');

  P.isOn = (name) => P.sides[name].side.classList.contains('on');
  P.panelOpen = () => Object.keys(P.sides).find((n) => P.isOn(n)) || null;
  /** Opens panel `name` (the glass morphs from the panel open now), or draws it again when it is open already. */
  P.open = (name) => {
    if (!ctx.opened()) return;
    const { btn } = P.sides[name];
    if (P.isOn(name)) P.draw(name);
    else btn.click();
  };
  P.close = (name = P.panelOpen()) => {
    if (name && P.isOn(name)) P.sides[name].btn.click();
  };
  // each panel is filled when it opens and drawn again after every change (main's renderPanels)
  P.draw = (name) => {
    const f = P.draws[name];
    if (f && P.isOn(name) && ctx.opened()) P.soft(P.sides[name].side, f);
  };
  P.drawAll = () => {
    if (P.sheetShown) P.sheetShown();
    for (const name of Object.keys(P.draws)) if (name !== 'filter' && name !== 'info') P.draw(name);
  };
  let lastOpen = null;
  for (const [name, { side }] of Object.entries(P.sides))
    new MutationObserver(() => {
      if (P.isOn(name) && !side.dataset.drawn) {
        side.dataset.drawn = '1';
        if (P.onOpen[name]) P.onOpen[name]();
        if (P.draws[name] && name !== 'filter' && name !== 'info') P.draws[name](side);
      }
      if (!P.isOn(name)) delete side.dataset.drawn;
      const now = P.panelOpen();
      if (now !== lastOpen) {
        const was = lastOpen;
        lastOpen = now;
        if (P.closed[was]) P.closed[was]();
        document.dispatchEvent(new CustomEvent('sh-panel', { detail: now }));
      }
      ctx.syncPads();
    }).observe(side, { attributes: true, attributeFilter: ['class'] });
  // what a panel does when it opens (the filter panel takes the selected column) and when it goes away (the chart
  // panel's picking on the sheet ends)
  P.onOpen = {};
  P.closed = {};

  /**
   * Draws panel `side` again with `fill(side)`: the glass eases to its new height, and only the parts that were not
   * there before fade in, so a click doesn't make the whole panel blink.
   */
  let softing = 0;
  P.soft = (side, fill) => {
    if (softing || reduce || !side.classList.contains('on') || !side.children.length) {
      softing++;
      try {
        fill(side);
      } finally {
        softing--;
      }
      return;
    }
    const parts = () => [
      ...side.querySelectorAll(SOFT_ITEMS),
      ...[...side.querySelectorAll('.side-body > *')].filter(
        (e) => !e.querySelector(SOFT_ITEMS) && !e.matches(SOFT_ITEMS)
      ),
    ];
    const words = (e) => e.className + '\u0001' + e.textContent;
    const h0 = side.offsetHeight,
      before = new Set(parts().map(words)),
      top = side.scrollTop;
    softing++;
    try {
      fill(side);
    } finally {
      softing--;
    }
    side.scrollTop = top;
    parts()
      .filter((e) => !before.has(words(e)))
      .forEach((e) => e.animate([{ opacity: 0 }, { opacity: 1 }], MOVE));
    const h1 = side.offsetHeight;
    if (h0 !== h1) {
      side.style.overflow = 'hidden';
      const a = side.animate([{ height: h0 + 'px' }, { height: h1 + 'px' }], MOVE);
      a.onfinish = a.oncancel = () => (side.style.overflow = '');
    }
  };

  // ---------- small parts every panel uses ----------
  /** The panel's heading and body: returns the body. */
  P.frame = (side, title) => {
    side.textContent = '';
    const body = el('div', 'side-body');
    side.append(el('h3', 'dyn', T(title)), body);
    return body;
  };
  P.label = (text) => el('div', 'side-label dyn', T(text));
  /** A button that does something, as the family's: no focus taken from the sheet, the click sound. */
  P.button = (cls, html, run, id) => {
    const b = el('button', cls);
    b.type = 'button';
    if (id) b.id = id;
    if (html != null) b.innerHTML = html;
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', (e) => {
      sound();
      run(e, b);
    });
    return b;
  };
  /** The family's sliding capsule: items [[key, label], …]; pick(key). */
  P.seg = (items, cur, pick, id) => {
    const seg = el('div', 'seg'),
      pl = el('i', 'pl');
    if (id) seg.id = id;
    seg.appendChild(pl);
    const btns = items.map(([k, t]) => {
      const b = el('button', 'sg dyn', T(t));
      b.type = 'button';
      b.dataset.k = k;
      b.setAttribute('aria-pressed', String(k === cur));
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => {
        sound();
        btns.forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
        place();
        pick(k);
      });
      seg.appendChild(b);
      return b;
    });
    // a row whose words don't fit wraps, as the filter panel's does; the pill follows
    const place = () => {
      const on = btns.find((b) => b.getAttribute('aria-pressed') === 'true');
      seg.classList.toggle(
        'rows',
        btns.some((b) => b.offsetTop !== btns[0].offsetTop)
      );
      if (!on) {
        pl.style.opacity = '0';
        return;
      }
      pl.style.opacity = '';
      pl.style.transform = `translate(${on.offsetLeft}px, ${on.offsetTop - 3}px)`;
      pl.style.width = on.offsetWidth + 'px';
      pl.style.height = on.offsetHeight + 'px';
    };
    pl.style.transition = 'none';
    requestAnimationFrame(() => {
      place();
      void pl.offsetWidth;
      pl.style.transition = '';
    });
    return seg;
  };
  /** A switch row (the family's toggle): label, on, flip(). */
  P.toggle = (id, label, on, flip) => {
    const r = P.button(
      'row compact',
      '<span class="row-t"><b></b></span><i class="tog"></i>',
      () => {
        flip();
        r.setAttribute('aria-checked', String(!(r.getAttribute('aria-checked') === 'true')));
      },
      id
    );
    r.setAttribute('role', 'switch');
    r.querySelector('b').textContent = T(label);
    r.setAttribute('aria-checked', String(!!on));
    return r;
  };
  P.icon = icon;
  P.say = (t) => ctx.say(t);
  /** Where the sheet's selection is, in rows of the file: { r1, r2, c1, c2 }. */
  P.fileBox = () => {
    const b = ctx.box();
    return { r1: ctx.fileRow(b.r1), r2: ctx.fileRow(b.r2), c1: b.c1, c2: b.c2 };
  };
  /** The rows of the file the selection covers, in the order shown. */
  P.fileRows = () => {
    const b = ctx.box(),
      out = [];
    for (let d = b.r1; d <= b.r2; d++) out.push(ctx.fileRow(d));
    return out;
  };
  /** Selects file row r (its place among the rows shown), columns c to c2. */
  P.selectFile = (r, c, r2 = r, c2 = c) => {
    const s = ctx.sheet(),
      top = ctx.frozenRows(s),
      shown = (x) => (x < top ? x : top + Math.max(0, ctx.dataRows(s).indexOf(x)));
    ctx.select(shown(r), c, shown(r2), c2);
  };

  // ---------- one step to undo ----------
  /**
   * Runs `run()`, which changes layers `names` of sheet `s`, as one step of the history (a copy of every layer before
   * and after). run() returning false changes nothing. Answers whether the step was taken.
   */
  P.layerStep = (s, names, run) => {
    if (ctx.readOnly()) {
      ctx.refuse();
      return false;
    }
    const before = snapLayers(s);
    if (run() === false) return false;
    names.forEach((n) => touch(s, n));
    const after = snapLayers(s);
    const put = (o) => {
      restoreLayers(s, o);
      names.forEach((n) => touch(s, n));
    };
    ctx.pushHist({ layer: { undo: () => put(before), redo: () => put(after) } });
    return true;
  };
  // a sheet's cells and layers as they are now, for a step that moves rows or adds and takes sheets
  const snapSheet = (s) => ({
    rows: s.rows.map((r) => (r ? r.slice() : r)),
    raw: s.raw ? s.raw.slice() : s.raw,
    x: s.x && {
      ...s.x,
      src: s.x.src.map((r) => (r ? r.slice() : r)),
      sty: s.x.sty.map((r) => (r ? r.slice() : r)),
      rowAttr: s.x.rowAttr.slice(),
      layers: s.x.layers ? new Set(s.x.layers) : s.x.layers,
    },
    layers: snapLayers(s),
    own: { ...s.panel },
  });
  const putSheet = (s, o) => {
    s.rows = o.rows.map((r) => (r ? r.slice() : r));
    s.raw = o.raw ? o.raw.slice() : o.raw;
    if (o.x)
      s.x = {
        ...o.x,
        src: o.x.src.map((r) => (r ? r.slice() : r)),
        sty: o.x.sty.map((r) => (r ? r.slice() : r)),
        rowAttr: o.x.rowAttr.slice(),
        layers: o.x.layers ? new Set(o.x.layers) : o.x.layers,
      };
    restoreLayers(s, o.layers);
    s.panel = { ...o.own };
    s.view = null;
  };
  /**
   * Runs `run()`, which may change anything of the sheets `list` (cells, rows, layers) and the list of sheets itself,
   * as one step of the history. run() returning false changes nothing.
   */
  P.bookStep = (list, run) => {
    if (ctx.readOnly()) {
      ctx.refuse();
      return false;
    }
    const book = ctx.book(),
      order0 = book.slice(),
      at0 = ctx.at(),
      before = list.map(snapSheet);
    if (run() === false) return false;
    const order1 = book.slice(),
      at1 = ctx.at(),
      after = list.map(snapSheet);
    const put = (order, snaps, at) => {
      book.length = 0;
      book.push(...order);
      list.forEach((s, i) => putSheet(s, snaps[i]));
      ctx.drawTabs();
      if (ctx.at() !== at && book[at]) ctx.switchSheet(at);
    };
    ctx.pushHist({ layer: { undo: () => put(order0, before, at0), redo: () => put(order1, after, at1) } });
    return true;
  };
  /** The block of filled cells around cell r, c of sheet s (to the first empty row and column), file rows. */
  P.around = (s, r, c) => {
    const filled = (rr, cc) => rr >= 0 && cc >= 0 && ctx.text(s, rr, cc) !== '';
    let r1 = r,
      r2 = r,
      c1 = c,
      c2 = c,
      grew = true;
    const span = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
    while (grew) {
      grew = false;
      if (r1 > 0 && span(c1, c2).some((cc) => filled(r1 - 1, cc))) (r1--, (grew = true));
      if (r2 < s.rows.length - 1 && span(c1, c2).some((cc) => filled(r2 + 1, cc))) (r2++, (grew = true));
      if (c1 > 0 && span(r1, r2).some((rr) => filled(rr, c1 - 1))) (c1--, (grew = true));
      if (span(r1, r2).some((rr) => filled(rr, c2 + 1))) (c2++, (grew = true));
    }
    // a totals row under the block is not part of what it adds up
    while (r2 > r1 + 1 && totalsRow(s.rows[r2], r2)) r2--;
    return { r: r1, c: c1, r2, c2 };
  };
  /** A sheet's own state kept by the panels (its order before sorting, its pivot table). */
  P.own = (s) => s.panel || (s.panel = {});

  // ---------- the parts ----------
  setupFilter(P);
  setupLineCard(P);
  setupComments(P);
  setupCF(P);
  setupObjects(P);
  setupChart(P);
  setupPivot(P);
  P.draws.info = null;

  Object.assign(hooks, {
    drawPanels: () => P.drawAll(),
    // the selection moved (main.js select): panels that follow it draw again
    selected: () => P.selected && P.selected(),
    panelOpen: () => P.panelOpen(),
    closePanel: () => P.close(),
    openInfo: () => P.open('info'),
  });

  // ---------- keys: a cell's link, its comment, and the picked object ----------
  window.addEventListener(
    'keydown',
    (e) => {
      if (!ctx.opened() || e.isComposing || ctx.editing()) return;
      const t = document.activeElement,
        typing = t && /INPUT|TEXTAREA/.test(t.tagName) && !t.closest('.x-edit');
      if (typing || document.querySelector('.ask-wrap.on, .dlg.on, .set.on')) return;
      const mod = modKey(e);
      if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        e.stopPropagation();
        hooks.openLinkCard();
        return;
      }
      if (e.shiftKey && !mod && e.key === 'F2') {
        e.preventDefault();
        e.stopPropagation();
        hooks.addComment();
        return;
      }
      if (P.objKey && P.objKey(e)) {
        e.preventDefault();
        e.stopPropagation();
      }
    },
    true
  );
  return P;
}
