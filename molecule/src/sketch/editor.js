// The structure editor: the sketch on an SVG over the stage, and what the pointer and keys do to it with the tool chosen
// in the dock. Clicking with a bond tool grows a bond from an atom (or starts one), dragging draws it where the pointer
// goes, in steps of 15°; clicking a bond changes it. Atoms take the chosen element; rings stand alone, hang from an
// atom or fuse onto a bond. The wheel zooms towards the pointer, the right or middle button moves the drawing.
import * as S from './model.js';
import { BOND, sketchSvg, textBox } from './render.js';

const NS = 'http://www.w3.org/2000/svg';
const RINGS = {
  benzene: [6, true],
  3: [3, false],
  4: [4, false],
  5: [5, false],
  6: [6, false],
  7: [7, false],
  8: [8, false],
};
const BOND_TOOLS = { single: [1, 0], double: [2, 0], triple: [3, 0], wedge: [1, 'wedge'], hash: [1, 'hash'] };
// a key pressed over an atom makes it that element, as in ChemDraw
const KEYS = { c: 'C', n: 'N', o: 'O', s: 'S', p: 'P', f: 'F', i: 'I', h: 'H', l: 'Cl', b: 'Br' };
const SNAP = Math.PI / 12;

/**
 * An editor in `host`. `onChange(sketch)` is told after every change, `onChoose(things)` when the selection changes.
 * Returns its controls.
 */
export function createEditor(host, { onChange = () => {}, onChoose = () => {} } = {}) {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'sk');
  svg.setAttribute('aria-hidden', 'true');
  const view = document.createElementNS(NS, 'g'),
    art = document.createElementNS(NS, 'g'),
    ghost = document.createElementNS(NS, 'g');
  ghost.setAttribute('class', 'sk-ghost');
  view.append(art, ghost);
  svg.append(view);
  host.append(svg);

  let s = S.emptySketch(),
    tool = 'single',
    element = 'C',
    ring = 'benzene',
    hot = null,
    chosen = [],
    at = { z: 1.3, x: 0, y: 0 },
    drag = null,
    past = [],
    ahead = [],
    typing = null;

  // ---------- where things are ----------
  const toModel = (e) => {
    const r = svg.getBoundingClientRect();
    return { x: (e.clientX - r.left - at.x) / at.z / BOND, y: (e.clientY - r.top - at.y) / at.z / BOND };
  };
  const place = () => view.setAttribute('transform', `translate(${at.x} ${at.y}) scale(${at.z})`);
  const segDist = (p, a, b) => {
    const dx = b.x - a.x,
      dy = b.y - a.y,
      t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
  };
  /** The thing under a point: an atom first, then a bond, an arrow, a plus sign, words. */
  function thingAt(p) {
    const a = S.atomNear(s, p.x, p.y, 0.3);
    if (a) return { kind: 'atom', id: a.id };
    let best = null,
      bd = 0.2;
    for (const b of s.bonds) {
      const d = segDist(p, S.atom(s, b.a), S.atom(s, b.b));
      if (d < bd) {
        bd = d;
        best = { kind: 'bond', id: b.id };
      }
    }
    if (best) return best;
    for (const r of s.arrows)
      if (segDist(p, { x: r.x1, y: r.y1 }, { x: r.x2, y: r.y2 }) < 0.22) return { kind: 'arrow', id: r.id };
    for (const q of s.pluses) if (Math.hypot(p.x - q.x, p.y - q.y) < 0.35) return { kind: 'plus', id: q.id };
    for (const t of s.texts) {
      const [x0, y0, x1, y1] = textBox(t);
      if (p.x >= x0 - 0.1 && p.x <= x1 + 0.1 && p.y >= y0 - 0.1 && p.y <= y1 + 0.1) return { kind: 'text', id: t.id };
    }
    return null;
  }
  const same = (a, b) => !!a && !!b && a.kind === b.kind && a.id === b.id;
  const exists = (t) =>
    !!t
    && (t.kind === 'atom'
      ? !!S.atom(s, t.id)
      : t.kind === 'bond'
        ? !!S.bond(s, t.id)
        : !!s[{ arrow: 'arrows', plus: 'pluses', text: 'texts' }[t.kind]].find((x) => x.id === t.id));

  // ---------- drawing ----------
  function paint() {
    art.innerHTML = sketchSvg(s, { hot, chosen: new Set(chosen.map((t) => t.kind + t.id)) });
  }
  function setHot(t) {
    if (same(t, hot) || (!t && !hot)) return;
    hot = t;
    paint();
  }
  function choose(list) {
    chosen = list.filter(exists);
    paint();
    onChoose(chosen);
  }

  // ---------- changes, each one undoable ----------
  const keep = () => {
    past.push(JSON.stringify(s));
    if (past.length > 200) past.shift();
    ahead = [];
  };
  function changed() {
    chosen = chosen.filter(exists);
    if (hot && !exists(hot)) hot = null;
    paint();
    onChange(s);
  }
  function change(run) {
    const before = JSON.stringify(s);
    run();
    if (JSON.stringify(s) === before) return;
    past.push(before);
    if (past.length > 200) past.shift();
    ahead = [];
    changed();
  }
  function undo() {
    if (!past.length) return false;
    ahead.push(JSON.stringify(s));
    s = JSON.parse(past.pop());
    changed();
    return true;
  }
  function redo() {
    if (!ahead.length) return false;
    past.push(JSON.stringify(s));
    s = JSON.parse(ahead.pop());
    changed();
    return true;
  }

  // ---------- what a click does with each tool ----------
  function click(p, t, e) {
    if (tool === 'select') {
      if (!t) choose(e.shiftKey ? chosen : []);
      else if (e.shiftKey) choose(chosen.some((c) => same(c, t)) ? chosen.filter((c) => !same(c, t)) : [...chosen, t]);
      else choose([t]);
      return;
    }
    if (tool === 'erase') {
      if (t) change(() => S.remove(s, t));
      return;
    }
    if (BOND_TOOLS[tool]) {
      const [order, stereo] = BOND_TOOLS[tool];
      if (t && t.kind === 'bond') change(() => S.bondClick(s, t.id, tool));
      else if (t && t.kind === 'atom') change(() => S.growBond(s, t.id, { order, stereo }));
      else if (!t) change(() => S.growBond(s, null, { at: p, angle: -Math.PI / 6, order, stereo }));
      return;
    }
    if (tool === 'atom') {
      if (t && t.kind === 'atom') change(() => S.setElement(s, t.id, element));
      else if (!t) change(() => S.addAtom(s, p.x, p.y, element));
      return;
    }
    if (tool === 'charge+' || tool === 'charge-') {
      if (t && t.kind === 'atom') change(() => S.addCharge(s, t.id, tool === 'charge+' ? 1 : -1));
      return;
    }
    if (tool === 'ring') {
      const [n, aromatic] = RINGS[ring];
      if (t && t.kind === 'atom') change(() => S.addRing(s, n, aromatic, { atomId: t.id }));
      else if (t && t.kind === 'bond') change(() => S.addRing(s, n, aromatic, { bondId: t.id }));
      else if (!t) change(() => S.addRing(s, n, aromatic, { at: p }));
      return;
    }
    if (tool === 'arrow') {
      if (!t) change(() => S.addArrow(s, p.x, p.y, p.x + 2.5, p.y));
      return;
    }
    if (tool === 'plus') {
      if (!t) change(() => S.addPlus(s, p.x, p.y));
      return;
    }
    if (tool === 'text') {
      if (t && t.kind === 'text') write(s.texts.find((x) => x.id === t.id));
      else if (!t) write(null, p);
    }
  }

  // a drag's end, bent to 15° steps from where it started (Shift keeps it free) and one bond long, unless it lands on
  // an atom already there
  function endOf(from, p, e, { onAtom = true, free = false } = {}) {
    if (onAtom) {
      const a = S.atomNear(s, p.x, p.y, 0.35, from.id);
      if (a) return { atom: a, x: a.x, y: a.y };
    }
    let g = Math.atan2(p.y - from.y, p.x - from.x);
    if (!e.shiftKey) g = Math.round(g / SNAP) * SNAP;
    const len = free ? Math.max(0.5, Math.hypot(p.x - from.x, p.y - from.y)) : 1;
    return { x: from.x + Math.cos(g) * len, y: from.y + Math.sin(g) * len, angle: g };
  }

  function drawGhost(a, b) {
    ghost.innerHTML = a
      ? `<line x1="${a.x * BOND}" y1="${a.y * BOND}" x2="${b.x * BOND}" y2="${b.y * BOND}"/>`
      : b
        ? `<rect x="${Math.min(b.x0, b.x1) * BOND}" y="${Math.min(b.y0, b.y1) * BOND}" width="${Math.abs(b.x1 - b.x0) * BOND}" height="${Math.abs(b.y1 - b.y0) * BOND}"/>`
        : '';
  }

  // ---------- the pointer ----------
  svg.addEventListener('pointerdown', (e) => {
    if (typing) finishWriting();
    const p = toModel(e);
    if (e.button === 1 || e.button === 2) {
      drag = { kind: 'pan', sx: e.clientX, sy: e.clientY, from: { ...at } };
      svg.setPointerCapture(e.pointerId);
      e.preventDefault();
      return;
    }
    if (e.button !== 0) return;
    const t = thingAt(p);
    drag = { kind: 'press', p, t, sx: e.clientX, sy: e.clientY, moved: false };
    if (tool === 'select') {
      if (t && !chosen.some((c) => same(c, t)) && !e.shiftKey) choose([t]);
      drag.kind = t ? 'move' : 'box';
      drag.last = p;
    }
    svg.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  svg.addEventListener('pointermove', (e) => {
    const p = toModel(e);
    if (!drag) {
      setHot(thingAt(p));
      return;
    }
    if (drag.kind === 'pan') {
      at = { ...at, x: drag.from.x + e.clientX - drag.sx, y: drag.from.y + e.clientY - drag.sy };
      place();
      return;
    }
    if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 4) return;
    if (!drag.moved) {
      drag.moved = true;
      if (drag.kind === 'move') keep();
    }
    if (drag.kind === 'move') {
      const things = chosen.length ? chosen : drag.t ? [drag.t] : [];
      S.move(s, things, p.x - drag.last.x, p.y - drag.last.y);
      drag.last = p;
      paint();
      return;
    }
    if (drag.kind === 'box') {
      drawGhost(null, { x0: drag.p.x, y0: drag.p.y, x1: p.x, y1: p.y });
      return;
    }
    // a bond or an arrow being drawn
    if (BOND_TOOLS[tool] && !(drag.t && drag.t.kind !== 'atom')) {
      const from = drag.t ? S.atom(s, drag.t.id) : drag.p;
      drawGhost(from, endOf(from, p, e));
      setHot(null);
    } else if (tool === 'arrow' && !drag.t) drawGhost(drag.p, endOf(drag.p, p, e, { onAtom: false, free: true }));
  });
  const release = (e) => {
    if (!drag) return;
    const d = drag;
    drag = null;
    ghost.innerHTML = '';
    if (d.kind === 'pan') return;
    const p = toModel(e);
    if (!d.moved) {
      if (d.kind === 'move' || d.kind === 'box' || d.kind === 'press') click(d.p, d.t, e);
      return;
    }
    if (d.kind === 'move') {
      const moved = (chosen.length ? chosen : [d.t]).filter((t) => t.kind === 'atom').map((t) => t.id);
      S.mergeAtoms(s, moved);
      changed();
      return;
    }
    if (d.kind === 'box') {
      const [x0, x1] = [Math.min(d.p.x, p.x), Math.max(d.p.x, p.x)],
        [y0, y1] = [Math.min(d.p.y, p.y), Math.max(d.p.y, p.y)],
        inside = (x, y) => x >= x0 && x <= x1 && y >= y0 && y <= y1,
        list = [
          ...s.atoms.filter((a) => inside(a.x, a.y)).map((a) => ({ kind: 'atom', id: a.id })),
          ...s.bonds
            .filter((b) => [b.a, b.b].every((i) => inside(S.atom(s, i).x, S.atom(s, i).y)))
            .map((b) => ({ kind: 'bond', id: b.id })),
          ...s.arrows.filter((r) => inside(r.x1, r.y1) && inside(r.x2, r.y2)).map((r) => ({ kind: 'arrow', id: r.id })),
          ...s.pluses.filter((q) => inside(q.x, q.y)).map((q) => ({ kind: 'plus', id: q.id })),
          ...s.texts.filter((t) => inside(t.x, t.y)).map((t) => ({ kind: 'text', id: t.id })),
        ];
      choose(e.shiftKey ? [...chosen, ...list.filter((t) => !chosen.some((c) => same(c, t)))] : list);
      return;
    }
    if (BOND_TOOLS[tool] && !(d.t && d.t.kind !== 'atom')) {
      const [order, stereo] = BOND_TOOLS[tool],
        from = d.t ? S.atom(s, d.t.id) : d.p,
        end = endOf(from, p, e);
      change(() => {
        const start = d.t ? d.t.id : S.addAtom(s, d.p.x, d.p.y);
        S.growBond(s, start, end.atom ? { to: end.atom.id, order, stereo } : { angle: end.angle, order, stereo });
      });
    } else if (tool === 'arrow' && !d.t) {
      const end = endOf(d.p, p, e, { onAtom: false, free: true });
      change(() => S.addArrow(s, d.p.x, d.p.y, end.x, end.y));
    } else click(d.p, d.t, e);
  };
  svg.addEventListener('pointerup', release);
  svg.addEventListener('pointercancel', () => {
    drag = null;
    ghost.innerHTML = '';
  });
  svg.addEventListener('pointerleave', () => !drag && setHot(null));
  svg.addEventListener('contextmenu', (e) => e.preventDefault());
  svg.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const r = svg.getBoundingClientRect(),
        mx = e.clientX - r.left,
        my = e.clientY - r.top,
        z = Math.max(0.25, Math.min(6, at.z * Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0015))));
      at = { z, x: mx - ((mx - at.x) * z) / at.z, y: my - ((my - at.y) * z) / at.z };
      place();
    },
    { passive: false }
  );

  // ---------- words ----------
  function write(t, p) {
    const box = document.createElement('textarea');
    box.className = 'sk-input';
    box.rows = 1;
    box.spellcheck = false;
    box.value = t ? t.text : '';
    const r = svg.getBoundingClientRect(),
      hr = host.getBoundingClientRect(),
      x = (t ? t.x : p.x) * BOND * at.z + at.x + r.left - hr.left,
      y = (t ? t.y : p.y) * BOND * at.z + at.y + r.top - hr.top;
    box.style.left = x - 6 + 'px';
    box.style.top = y - 14 + 'px';
    host.append(box);
    typing = { box, t, p };
    box.focus();
    box.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') {
        e.preventDefault();
        typing = null;
        box.remove();
      } else if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        finishWriting();
      }
    });
    box.addEventListener('blur', () => typing && typing.box === box && finishWriting());
  }
  function finishWriting() {
    if (!typing) return;
    const { box, t, p } = typing;
    typing = null;
    const text = box.value.replace(/\s+$/, '');
    box.remove();
    if (t) change(() => S.setText(s, t.id, text));
    else if (text) change(() => S.addText(s, p.x, p.y, text));
  }

  // ---------- keys ----------
  /** A key for the editor: true when it was used. */
  function key(e) {
    if (typing) return false;
    const mod = e.ctrlKey || e.metaKey,
      k = e.key;
    if (mod && k.toLowerCase() === 'z') return e.shiftKey ? redo() || true : undo() || true;
    if (mod && k.toLowerCase() === 'y') return redo() || true;
    if (mod && k.toLowerCase() === 'a') {
      choose([
        ...s.atoms.map((a) => ({ kind: 'atom', id: a.id })),
        ...s.bonds.map((b) => ({ kind: 'bond', id: b.id })),
        ...s.arrows.map((r) => ({ kind: 'arrow', id: r.id })),
        ...s.pluses.map((q) => ({ kind: 'plus', id: q.id })),
        ...s.texts.map((t) => ({ kind: 'text', id: t.id })),
      ]);
      return true;
    }
    if (mod || e.altKey) return false;
    if (k === 'Delete' || k === 'Backspace') {
      const list = chosen.length ? chosen : hot ? [hot] : [];
      if (!list.length) return false;
      change(() => S.removeAll(s, list));
      return true;
    }
    if (k === 'Escape' && chosen.length) {
      choose([]);
      return true;
    }
    if (hot && hot.kind === 'atom' && KEYS[k.toLowerCase()] && !e.shiftKey) {
      change(() => S.setElement(s, hot.id, KEYS[k.toLowerCase()]));
      return true;
    }
    if (hot && hot.kind === 'atom' && (k === '+' || k === '-')) {
      change(() => S.addCharge(s, hot.id, k === '+' ? 1 : -1));
      return true;
    }
    if (hot && hot.kind === 'bond' && ['1', '2', '3'].includes(k)) {
      change(() => {
        const b = S.bond(s, hot.id);
        b.order = +k;
        b.stereo = 0;
      });
      return true;
    }
    return false;
  }

  /** The whole drawing in the middle of the room, at a size that shows it whole but never larger than 1.3 times. */
  function fit(room) {
    const b = S.bounds(s),
      w = room ? room.w : svg.clientWidth,
      h = room ? room.h : svg.clientHeight,
      cx = room ? room.cx : w / 2,
      cy = room ? room.cy : h / 2;
    if (!b) {
      at = { z: 1.3, x: cx, y: cy };
    } else {
      const bw = (b[2] - b[0] + 2) * BOND,
        bh = (b[3] - b[1] + 2) * BOND,
        z = Math.max(0.3, Math.min(1.3, w / bw, h / bh));
      at = { z, x: cx - ((b[0] + b[2]) / 2) * BOND * z, y: cy - ((b[1] + b[3]) / 2) * BOND * z };
    }
    place();
  }

  place();
  paint();
  return {
    svg,
    get sketch() {
      return s;
    },
    /** A new sketch to edit; undo starts afresh. */
    load(next) {
      s = next;
      past = [];
      ahead = [];
      hot = null;
      chosen = [];
      paint();
    },
    /** The sketch replaced as one undoable change (a tidy-up). */
    replace(next) {
      change(() => {
        s = next;
      });
    },
    get tool() {
      return tool;
    },
    setTool(t, opt) {
      tool = t;
      if (t === 'atom' && opt) element = opt;
      if (t === 'ring' && opt) ring = opt;
      svg.dataset.tool = t;
      if (typing) finishWriting();
    },
    get element() {
      return element;
    },
    get ring() {
      return ring;
    },
    get chosen() {
      return chosen;
    },
    undo,
    redo,
    get canUndo() {
      return past.length > 0;
    },
    get canRedo() {
      return ahead.length > 0;
    },
    key,
    /** Where a point of the sketch (in bonds) is on the screen, for a test's pointer. */
    toScreen(p) {
      const r = svg.getBoundingClientRect();
      return { x: r.left + at.x + p.x * BOND * at.z, y: r.top + at.y + p.y * BOND * at.z };
    },
    fit,
    paint,
    finishWriting,
  };
}
