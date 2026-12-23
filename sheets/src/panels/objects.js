// Pictures, shapes, text boxes and charts over the sheet: one is picked with a click (a frame with eight handles and a
// small bar of what can be done to it over it), moved by dragging, sized by its handles (a picture's corners keep its
// shape), taken away with Delete. Insert › 图片 reads a picture through the system's open dialog.
//
// Objects live in s.objs; each is placed by `from` (its top-left cell and the offset in it, in px), `to` (the same for
// its bottom-right corner) and `w`, `h` (px).
import { el, icon, sound } from '@dotany/web/shared.js';
import { T } from '@dotany/web/i18n.js';
import { os } from '@dotany/web/keys.js';
import * as own from '../backend.js';
import { hooks } from '../hooks.js';

// the eight handles: which edges each moves (left, top, right, bottom); the corners first
const HANDLES = [
  [1, 1, 0, 0],
  [0, 1, 1, 0],
  [1, 0, 0, 1],
  [0, 0, 1, 1],
  [0, 1, 0, 0],
  [0, 0, 0, 1],
  [1, 0, 0, 0],
  [0, 0, 1, 0],
];
// what a picture's first bytes say it is
function pictureType(b) {
  if (b.length < 12) return null;
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'image/gif';
  if (b[0] === 0x42 && b[1] === 0x4d) return 'image/bmp';
  if (String.fromCharCode(...b.slice(0, 4)) === 'RIFF' && String.fromCharCode(...b.slice(8, 12)) === 'WEBP')
    return 'image/webp';
  return null;
}
function dataUrl(bytes, type) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return `data:${type};base64,${btoa(s)}`;
}
const imageSize = (src) =>
  new Promise((ok) => {
    const img = new Image();
    img.onload = () => ok({ w: img.naturalWidth, h: img.naturalHeight });
    img.onerror = () => ok(null);
    img.src = src;
  });

export function setupObjects(P) {
  const { ctx } = P;
  let picked = null; // the id of the picked object of the sheet in view
  const objOf = (s = ctx.sheet(), id = picked) => (s.objs || []).find((o) => String(o.id) === String(id)) || null;
  P.pickedObj = () => (picked == null ? null : objOf());

  // ---------- where an object is, in the grid's own pixels ----------
  const shownRow = (s, r) => {
    const top = ctx.frozenRows(s);
    if (r < top) return r;
    const list = ctx.dataRows(s),
      i = list.indexOf(r);
    if (i >= 0) return top + i;
    // rows past the end of the data follow the last one shown, the way the grid numbers them
    const end = top + list.length,
      base = s === ctx.sheet() ? ctx.fileRow(end) : s.rows.length;
    return r >= base ? end + (r - base) : -1;
  };
  const pointOf = (s, a) => {
    const d = shownRow(s, a.r);
    if (d < 0) return null;
    return { x: ctx.grid.colLeft(a.c) + (a.dx || 0), y: ctx.grid.rowTop(d) + (a.dy || 0) };
  };
  /** An object's box { x, y, w, h } in the grid's pixels, or null when its row is not shown. */
  P.objBox = (o, s = ctx.sheet()) => {
    const p = pointOf(s, o.from);
    if (!p) return null;
    const q = o.to ? pointOf(s, o.to) : null;
    return { x: p.x, y: p.y, w: q ? q.x - p.x : o.w || 120, h: q ? q.y - p.y : o.h || 80 };
  };
  /** The cell anchor { r, c, dx, dy } (file rows) of a point in the grid's pixels. */
  P.anchorAt = (x, y) => {
    const g = ctx.grid,
      c = Math.max(0, g.colAt(Math.max(0, x))),
      d = Math.max(0, g.rowAt(Math.max(0, y)));
    return { r: ctx.fileRow(d), c, dx: Math.round(x - g.colLeft(c)), dy: Math.round(y - g.rowTop(d)) };
  };
  /** Puts object o at box b (grid pixels): its anchors and size. */
  P.placeAt = (o, b) => {
    o.from = { ...(o.from || {}), ...P.anchorAt(b.x, b.y) };
    o.to = { ...(o.to || {}), ...P.anchorAt(b.x + b.w, b.y + b.h) };
    o.w = Math.round(b.w);
    o.h = Math.round(b.h);
  };
  /** A number no object of the workbook has as its id. */
  P.newId = () => {
    let n = 1000;
    for (const s of ctx.book()) for (const o of s.objs || []) if (+o.id >= n) n = +o.id + 1;
    return n;
  };
  /** One step to undo that changes the objects of sheet s. */
  P.objStep = (s, run) => P.layerStep(s, ['objs'], run);
  // an object changed in a step: a copy in its place, so the step before keeps the old one
  P.editObj = (s, id, change) =>
    P.objStep(s, () => {
      const i = (s.objs || []).findIndex((o) => String(o.id) === String(id));
      if (i < 0) return false;
      const o = { ...s.objs[i], ...(s.objs[i].chart ? { chart: { ...s.objs[i].chart } } : {}) };
      if (change(o) === false) return false;
      s.objs = s.objs.slice();
      s.objs[i] = o;
    });

  // ---------- picking, and the frame with its handles ----------
  const bar = el('div', 'sel-bar');
  bar.id = 'objBar';
  bar.addEventListener('mousedown', (e) => e.preventDefault());
  bar.addEventListener('pointerdown', (e) => e.stopPropagation());
  document.body.appendChild(bar);
  hooks.objDrawn = (part, o) => {
    if (picked == null || String(o.id) !== String(picked)) return;
    part.classList.add('picked');
    const box = el('div', 'box');
    for (let i = 0; i < 8; i++) box.appendChild(el('i'));
    part.appendChild(box);
    requestAnimationFrame(placeBar);
  };
  P.pick = (id) => {
    picked = id;
    redraw();
  };
  P.unpick = () => {
    if (picked == null) return;
    const was = P.pickedObj();
    picked = null;
    // the chart panel belongs to the picked chart: it goes with it (not while cells are picked for its data)
    if (was && was.kind === 'chart' && P.isOn('chart') && !P.chartPicking()) P.close('chart');
    redraw();
  };
  const redraw = () => {
    ctx.grid.invalidate();
    ctx.grid.placeObjects(true);
    placeBar();
    document.dispatchEvent(new CustomEvent('sh-object', { detail: P.pickedObj() }));
  };
  const partsOf = (id) => [...ctx.gridEl.querySelectorAll(`.x-obj[data-obj="${CSS.escape(String(id))}"]`)];
  function barButton(ic, label, run) {
    const b = el('button', 'tb');
    b.type = 'button';
    b.innerHTML = icon(ic);
    if (label) b.appendChild(el('span', 'dyn', T(label)));
    else b.setAttribute('aria-label', T('删除'));
    b.addEventListener('click', (e) => {
      sound();
      run(e, b);
    });
    return b;
  }
  let barFor = null;
  function placeBar() {
    const o = P.pickedObj(),
      part = o && partsOf(o.id)[0];
    bar.classList.toggle('on', !!part && !drag);
    // while an object is picked the cell selection steps back (its frame and fill handle would sit over the object)
    ctx.stage.classList.toggle('obj-picked', !!part);
    if (!part) {
      barFor = null;
      return;
    }
    const kind = o.kind === 'chart' ? 'chart' : o.kind === 'pic' ? 'pic' : 'shape';
    if (barFor !== kind) {
      barFor = kind;
      bar.textContent = '';
      if (kind === 'chart')
        bar.append(
          barButton('chart-column', '编辑图表', () => (P.isOn('chart') ? P.close('chart') : P.open('chart'))),
          barButton('chart-line', '更改类型', (e, b) => hooks.chartTypeMenu && hooks.chartTypeMenu(b)),
          barButton('copy', os({ windows: '复制', mac: '拷贝' }), () => copyChart()),
          barButton('trash-2', null, () => remove())
        );
      else {
        if (kind === 'pic') bar.append(barButton('image', '替换图片', () => insertPicture(true)));
        bar.append(barButton('trash-2', null, () => remove()));
      }
    }
    const r = part.getBoundingClientRect(),
      st = ctx.stage.getBoundingClientRect();
    bar.style.position = 'fixed';
    // centred over the object, but kept inside the grid and clear of an open side panel, so it can always be reached
    const side = document.querySelector('aside.side.on'),
      right = Math.min(st.right, side ? side.getBoundingClientRect().left : Infinity) - 8,
      w = bar.offsetWidth;
    bar.style.left = Math.round(Math.max(st.left + 8, Math.min(right - w, r.left + r.width / 2 - w / 2))) + 'px';
    // the stage goes on under the top bar and the format bar: this one stays below them
    const under = document.querySelector('.chrome').getBoundingClientRect().bottom;
    bar.style.top = Math.round(Math.max(under + 8, r.top - 50)) + 'px';
  }
  ctx.stage.addEventListener('scroll', () => picked != null && placeBar(), { passive: true });
  addEventListener('resize', () => picked != null && placeBar());
  // a side panel opening or closing changes the room the bar has
  document.addEventListener('sh-panel', () => picked != null && placeBar());

  // ---------- moving and sizing ----------
  let drag = null;
  ctx.stage.addEventListener(
    'pointerdown',
    (e) => {
      const part = e.target.closest && e.target.closest('.x-obj');
      if (!part) {
        if (picked != null && !e.target.closest('.sel-bar')) P.unpick();
        return;
      }
      if (e.button !== 0) return;
      const s = ctx.sheet(),
        o = objOf(s, part.dataset.obj);
      if (!o) return;
      e.preventDefault();
      e.stopPropagation();
      if (ctx.editing()) return;
      const handle = e.target.closest('.box i');
      const which = handle ? [...handle.parentElement.children].indexOf(handle) : -1;
      if (String(picked) !== String(o.id)) P.pick(o.id);
      if (ctx.readOnly()) return;
      const b = P.objBox(o, s);
      if (!b) return;
      drag = { id: o.id, s, which, sx: e.clientX, sy: e.clientY, b, moved: false, kind: o.kind, parts: partsOf(o.id) };
      drag.start = drag.parts.map((p) => ({ l: parseFloat(p.style.left), t: parseFloat(p.style.top) }));
      try {
        ctx.stage.setPointerCapture(e.pointerId);
      } catch {
        /* the pointer may be gone already */
      }
    },
    true
  );
  const boxNow = (e) => {
    const g = drag.b,
      mx = e.clientX - drag.sx,
      my = e.clientY - drag.sy;
    if (drag.which < 0) return { x: Math.max(0, g.x + mx), y: Math.max(0, g.y + my), w: g.w, h: g.h };
    const [l, t, r, b] = HANDLES[drag.which],
      minW = drag.kind === 'chart' ? 280 : 24,
      minH = drag.kind === 'chart' ? 200 : 24;
    const w = Math.max(minW, g.w + (r ? mx : 0) - (l ? mx : 0));
    let h = Math.max(minH, g.h + (b ? my : 0) - (t ? my : 0));
    // a picture's corners keep its shape
    if (drag.kind === 'pic' && drag.which < 4) h = Math.max(minH, Math.round((w * g.h) / g.w));
    return { x: g.x + (l ? g.w - w : 0), y: g.y + (t ? g.h - h : 0), w, h };
  };
  addEventListener('pointermove', (e) => {
    if (!drag) return;
    const mx = e.clientX - drag.sx,
      my = e.clientY - drag.sy;
    if (!drag.moved && Math.abs(mx) + Math.abs(my) < 3) return;
    drag.moved = true;
    bar.classList.remove('on');
    const n = boxNow(e),
      g = drag.b;
    drag.parts.forEach((p, i) => {
      p.style.left = drag.start[i].l + (n.x - g.x) + 'px';
      p.style.top = drag.start[i].t + (n.y - g.y) + 'px';
      p.style.width = n.w + 'px';
      p.style.height = n.h + 'px';
    });
  });
  const endDrag = (e) => {
    if (!drag) return;
    const d = drag,
      box = d.moved ? boxNow(e) : null;
    drag = null;
    if (!box) {
      placeBar();
      return;
    }
    P.editObj(d.s, d.id, (o) => P.placeAt(o, box));
    placeBar();
  };
  addEventListener('pointerup', endDrag);
  addEventListener('pointercancel', endDrag);
  ctx.stage.addEventListener(
    'dblclick',
    (e) => {
      const at = document.elementFromPoint(e.clientX, e.clientY) || e.target;
      const part = at.closest && at.closest('.x-obj');
      if (!part) return;
      e.stopPropagation();
      const o = objOf(ctx.sheet(), part.dataset.obj);
      if (o && o.kind === 'chart') {
        P.pick(o.id);
        P.open('chart');
      }
    },
    true
  );
  // keys while an object is picked: Delete takes it away, Esc lets go of it
  P.objKey = (e) => {
    if (picked == null || !P.pickedObj()) return false;
    if (e.key === 'Delete' || e.key === 'Backspace') {
      remove();
      return true;
    }
    if (e.key === 'Escape') {
      P.unpick();
      return true;
    }
    return false;
  };

  // ---------- what the bar does ----------
  function remove() {
    const s = ctx.sheet(),
      o = P.pickedObj();
    if (!o) return;
    const chart = o.kind === 'chart';
    if (!P.objStep(s, () => void (s.objs = s.objs.filter((x) => x !== o)))) return;
    picked = null;
    if (chart && P.isOn('chart')) P.close('chart');
    redraw();
    P.say(T(chart ? '已删除图表；按 {Mod+Z} 可撤销' : '已删除图片；按 {Mod+Z} 可撤销'));
  }
  // the chart as a picture on the clipboard, as it shows (its colours taken from the page)
  async function copyChart() {
    const o = P.pickedObj(),
      part = o && partsOf(o.id)[0],
      svg = part && part.querySelector('svg');
    if (!svg) return;
    try {
      const copy = svg.cloneNode(true),
        src = [...svg.querySelectorAll('*')],
        dst = [...copy.querySelectorAll('*')];
      src.forEach((n, i) => {
        const cs = getComputedStyle(n);
        for (const k of ['fill', 'stroke', 'stroke-width', 'opacity', 'font-size', 'font-weight', 'font-family'])
          dst[i].style.setProperty(k, cs.getPropertyValue(k));
      });
      const w = part.offsetWidth,
        h = part.offsetHeight;
      copy.setAttribute('width', w);
      copy.setAttribute('height', h);
      copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      const url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(copy));
      const img = new Image();
      await new Promise((ok, no) => {
        img.onload = ok;
        img.onerror = no;
        img.src = url;
      });
      const cv = document.createElement('canvas');
      cv.width = w * 2;
      cv.height = h * 2;
      const g = cv.getContext('2d');
      g.fillStyle = getComputedStyle(part).backgroundColor || '#fff';
      g.fillRect(0, 0, cv.width, cv.height);
      g.scale(2, 2);
      g.drawImage(img, 0, 0, w, h);
      const blob = await new Promise((ok) => cv.toBlob(ok, 'image/png'));
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      P.say(T(os({ windows: '已复制图表，可粘贴至其他工作表或应用', mac: '已拷贝图表，可粘贴至其他工作表或应用' })));
    } catch {
      // the clipboard refused it (no permission, or the window lost focus): nothing was copied
      P.say(T(os({ windows: '未能复制图表，请重试', mac: '未能拷贝图表，请重试' })));
    }
  }

  // ---------- a picture from a file ----------
  async function insertPicture(replace = false) {
    if (!ctx.opened()) return;
    if (ctx.readOnly()) return ctx.refuse();
    const s = ctx.sheet(),
      old = replace ? P.pickedObj() : null;
    let bytes;
    try {
      bytes = new Uint8Array((await own.picturePick(T('图片'))) || []);
    } catch {
      return;
    }
    if (!bytes.length) return;
    const type = pictureType(bytes),
      src = type && dataUrl(bytes, type),
      size = src && (await imageSize(src));
    if (!size || !size.w || !size.h) return P.say(T('无法识别或显示该图片文件'));
    if (old) {
      P.editObj(s, old.id, (o) => {
        const b = P.objBox(o, s) || { x: 0, y: 0, w: o.w || size.w, h: o.h || size.h };
        o.src = src;
        delete o.fmt;
        P.placeAt(o, { x: b.x, y: b.y, w: b.w, h: Math.max(1, Math.round((b.w * size.h) / size.w)) });
      });
      redraw();
      return;
    }
    const w = Math.min(320, size.w),
      h = Math.max(1, Math.round((w * size.h) / size.w)),
      at = P.fileBox(),
      p = pointOf(s, { r: at.r1, c: at.c1, dx: 0, dy: 0 }) || { x: 0, y: 0 };
    const o = { id: P.newId(), kind: 'pic', src };
    P.placeAt(o, { x: p.x, y: p.y, w, h });
    if (P.objStep(s, () => void (s.objs = [...(s.objs || []), o]))) P.pick(o.id);
  }

  // the picked object goes when the sheet in view changes or the workbook closes
  let shownSheet = null;
  P.sheetShown = () => {
    const s = ctx.sheet();
    if (s !== shownSheet) {
      shownSheet = s;
      if (picked != null && !objOf(s)) {
        picked = null;
        placeBar();
      }
    }
    if (picked != null && !objOf(s)) {
      picked = null;
      placeBar();
    }
  };
  P.redrawObjects = redraw;
  Object.assign(hooks, {
    insertPicture: () => insertPicture(false),
    objectSelected: () => P.pickedObj(),
  });
}
