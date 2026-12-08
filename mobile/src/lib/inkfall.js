// 落墨 Inkfall: the typing feel of every text field in the app. A drawn caret glides to where the next letter goes and
// blinks only once it is still; typed letters fade in where they land.
//
// While a field has focus, its words are drawn by a layer laid exactly over it (so letters can settle in) with a caret
// that glides; the native field keeps the value, the selection and all keyboard behaviour. On blur it shows its own text
// again, so a value changed from code while unfocused is never shown stale. The field must sit in a wrapper with
// `position: relative`; a <textarea> also needs its page's `.inkfall-layer.multi` rule, which wraps the layer's words.
//
// Pages read it as `window.Inkfall`; under Node the pure part is exported for the unit tests.
(function (root) {
  const TAU = 38;      // ms: caret ease-out time constant (~30ms halfway, ~110ms to land)
  const FOLLOW = 320;  // ms: keep re-measuring the caret target this long after a change (marks widen in 140ms)
  const REST = 520;    // ms: still this long before the caret starts to blink
  const FRESH = 240;   // ms: how long a typed letter takes to settle

  // one frame of the glide: cover 1 - e^(-dt/τ) of what is left; land exactly once within 0.3px
  function glideStep(cur, target, dt) {
    const k = 1 - Math.exp(-Math.max(0, dt) / TAU), next = {};
    let moving = false;
    for (const key of Object.keys(target)) {
      const v = cur[key] + (target[key] - cur[key]) * k;
      if (Math.abs(target[key] - v) > 0.3) moving = true;
      next[key] = v;
    }
    return moving ? { pos: next, moving } : { pos: { ...target }, moving };
  }

  // a jump to another line or far along one lands at once: the glide is for writing and stepping
  const farJump = (cur, target, lineH) =>
    !cur || Math.abs(target.y - cur.y) > lineH * 2.2 || Math.abs(target.x - cur.x) > 360;

  // the one stretch that changed between two values: before[from, oldTo) became after[from, newTo)
  function changeOf(before, after) {
    let s = 0;
    const n = Math.min(before.length, after.length);
    while (s < n && before.charCodeAt(s) === after.charCodeAt(s)) s++;
    let e = 0;
    while (e < n - s && before.charCodeAt(before.length - 1 - e) === after.charCodeAt(after.length - 1 - e)) e++;
    return { from: s, oldTo: before.length - e, newTo: after.length - e };
  }

  // a settling range carried across a later edit; null once the edit eats into it
  function mapRange(r, c) {
    const d = (c.newTo - c.from) - (c.oldTo - c.from);
    if (r.to <= c.from) return r;
    if (r.from >= c.oldTo) return { ...r, from: r.from + d, to: r.to + d };
    return null;
  }

  const pure = { TAU, FOLLOW, REST, FRESH, glideStep, farJump, changeOf, mapRange };
  if (typeof document === 'undefined') { module.exports = pure; return; }

  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  // the theme can change while a field is in use (from settings, or from the system): its ink follows. Only a real change
  // counts: reading the ink again touches the field's classes, and a page that answers class changes by setting its own on
  // the root would otherwise go round forever
  const recolors = new Set();
  let shade = '';
  const recolorAll = () => {
    const r = document.documentElement, s = [r.dataset.theme, r.className, matchMedia('(prefers-color-scheme: dark)').matches].join(' ');
    if (s === shade) return;
    shade = s; recolors.forEach((f) => f());
  };
  new MutationObserver(recolorAll).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class'] });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', recolorAll);
  const COPY = ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'letterSpacing', 'wordSpacing', 'textTransform', 'lineHeight', 'fontVariantNumeric', 'fontFeatureSettings'];

  function inkfall(input) {
    if (input._inkfall) return input._inkfall;
    const wrap = input.parentElement;
    const ink = document.createElement('span'), tx = document.createElement('span'), caret = document.createElement('i');
    // a textarea wraps its words: the layer wraps them the same way, and the caret is found on its line
    const multi = input.tagName === 'TEXTAREA';
    ink.className = 'inkfall-layer' + (multi ? ' multi' : ''); caret.className = 'inkfall-caret';
    ink.setAttribute('aria-hidden', 'true'); caret.setAttribute('aria-hidden', 'true');
    ink.appendChild(tx); wrap.append(ink, caret);

    let value = input.value, fresh = [], compFrom = -1, cur = null, raf = 0, last = 0, movedAt = 0, sig = '', box = null, settle = 0;

    function place() {
      const cs = getComputedStyle(input);
      for (const k of COPY) ink.style[k] = cs[k];
      const pl = parseFloat(cs.paddingLeft) + parseFloat(cs.borderLeftWidth), pt = parseFloat(cs.paddingTop) + parseFloat(cs.borderTopWidth);
      const w = input.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      const h = input.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
      box = { left: input.offsetLeft + pl, top: input.offsetTop + pt, w, h, fs: parseFloat(cs.fontSize), lh: parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.4 };
      Object.assign(ink.style, { left: box.left + 'px', top: box.top + 'px', width: w + 'px', height: h + 'px', lineHeight: multi ? cs.lineHeight : h + 'px' });
    }
    // the words; fresh ones wrapped, their age as a negative delay so a redraw continues instead of restarting
    function draw() {
      const now = performance.now();
      fresh = fresh.filter(f => now - f.t < FRESH);
      tx.textContent = '';
      let at = 0;
      for (const f of [...fresh].sort((a, b) => a.from - b.from)) {
        if (f.from < at) continue;
        if (f.from > at) tx.append(value.slice(at, f.from));
        const s = document.createElement('span');
        s.className = 'inkfall-fresh'; s.style.animationDelay = `-${Math.round(now - f.t)}ms`; s.textContent = value.slice(f.from, f.to);
        tx.appendChild(s); at = f.to;
      }
      if (at < value.length) tx.append(value.slice(at));
      clearTimeout(settle);
      if (fresh.length) settle = setTimeout(() => { if (wrap.classList.contains('is-inkfall')) draw(); }, FRESH + 20);
    }
    function target() {
      if (input.selectionStart !== input.selectionEnd) return null; // a selection: no caret, like Word
      let off = input.selectionStart ?? value.length, x = 0, y = 0, node;
      const walker = document.createTreeWalker(tx, NodeFilter.SHOW_TEXT);
      while ((node = walker.nextNode())) {
        if (off <= node.length) {
          const r = document.createRange(); r.setStart(node, off); r.setEnd(node, off);
          const rr = r.getBoundingClientRect(), tr = tx.getBoundingClientRect();
          x = rr.left - tr.left; y = rr.top - tr.top;
          break;
        }
        off -= node.length;
      }
      if (!node && tx.lastChild) x = tx.getBoundingClientRect().width;
      if (multi) {
        const h = Math.min(box.lh, box.fs * 1.25), line = Math.floor((y + box.lh / 2) / box.lh);
        return { x: box.left + x, y: box.top + line * box.lh + (box.lh - h) / 2 - input.scrollTop, h };
      }
      const h = Math.min(box.h, box.fs * 1.25);
      return { x: box.left + x - input.scrollLeft, y: box.top + (box.h - h) / 2, h };
    }
    function frame(now) {
      raf = 0;
      if (!wrap.classList.contains('is-inkfall')) return;
      const dt = Math.min(64, now - last); last = now;
      if (input.value !== value) { const c = changeOf(value, input.value); fresh = fresh.map(f => mapRange(f, c)).filter(Boolean); value = input.value; draw(); }
      const s = `${value.length}|${input.selectionStart}|${input.selectionEnd}|${input.scrollLeft}|${input.scrollTop}|${input.clientWidth}|${input.clientHeight}`;
      if (s !== sig) { sig = s; place(); tx.style.transform = multi ? `translateY(${-input.scrollTop}px)` : `translateX(${-input.scrollLeft}px)`; }
      const t = target();
      caret.classList.toggle('on', !!t);
      if (t) {
        const was = cur;
        let moving = false;
        if (reduce || farJump(cur, t, t.h)) cur = { ...t };
        else ({ pos: cur, moving } = glideStep(cur, t, dt));
        if (moving || !was || was.x !== cur.x || was.y !== cur.y) movedAt = now;
        caret.style.transform = `translate(${cur.x}px, ${cur.y}px)`;
        caret.style.height = cur.h + 'px';
        caret.classList.toggle('is-blink', now - movedAt > REST);
      } else cur = null;
      raf = requestAnimationFrame(frame); // a field is small: watch it while focused (values set from code, scroll, selection)
    }
    function kick() { movedAt = performance.now(); caret.classList.remove('is-blink'); if (!raf) { last = performance.now(); raf = requestAnimationFrame(frame); } }

    input.addEventListener('input', (e) => {
      const c = changeOf(value, input.value);
      fresh = fresh.map(f => mapRange(f, c)).filter(Boolean);
      // typed letters settle in; pastes, deletions and text still being composed do not
      if (!reduce && !e.isComposing && /^insert(Text|ReplacementText)$/.test(e.inputType || 'insertText') && c.newTo > c.from) {
        fresh.push({ from: c.from, to: c.newTo, t: performance.now() });
      }
      value = input.value; draw(); kick();
    });
    input.addEventListener('compositionstart', () => { compFrom = input.selectionStart; });
    input.addEventListener('compositionend', () => {
      const from = compFrom; compFrom = -1;
      setTimeout(() => {
        value = input.value;
        const to = input.selectionStart;
        if (!reduce && from >= 0 && to > from) fresh.push({ from, to, t: performance.now() });
        draw(); kick();
      }, 0);
    });
    input.addEventListener('keydown', kick);
    input.addEventListener('pointerdown', kick);
    input.addEventListener('focus', on);
    input.addEventListener('blur', () => { wrap.classList.remove('is-inkfall'); cancelAnimationFrame(raf); raf = 0; cur = null; fresh = []; });
    function on() {
      if (input.readOnly || input.disabled) return;
      value = input.value; fresh = []; sig = ''; cur = null;
      color();
      place(); draw();
      wrap.classList.add('is-inkfall');
      kick();
    }
    // the field's own color, read while it is still showing it, where any transition will land
    function color() {
      const was = wrap.classList.contains('is-inkfall'), tr = input.style.transition;
      wrap.classList.remove('is-inkfall'); input.style.transition = 'none';
      ink.style.color = getComputedStyle(input).color;
      input.style.transition = tr;
      if (was) wrap.classList.add('is-inkfall');
    }
    recolors.add(() => { if (wrap.classList.contains('is-inkfall')) color(); });
    input._inkfall = on;
    if (document.activeElement === input) on();
    return on;
  }

  root.Inkfall = { ...pure, inkfall };
})(globalThis);
