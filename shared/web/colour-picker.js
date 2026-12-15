// The custom colour, as DotAny Image draws it in its side panels: a ring swatch at the end of a row of colours that
// opens a box under the row with a saturation and value square, a hue bar and R, G and B fields. A tool may add an
// eyedropper beside the fields, to take a colour from what it shows.
//
// What it is open on and the last custom colour live in a `state` the tool keeps ({ open, colour }), so a panel drawn
// again shows the same. Colours go in and out as '#RRGGBB'. Its styles are each tool's (.swatch.custom, .cp, .cp-*),
// the same in every tool that has it.
import { el, icon, sound } from './shared.js';
import { T } from './i18n.js';
import { toHex, fromHex, toHsv, fromHsv } from './colour.js';

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/** What a tool keeps for its custom colour: whether the box is open and the last colour made in it. */
export const colourState = () => ({ open: false, colour: null });

/**
 * The ring swatch (`more`) and its box (`box`), for a tool to put where its colours are.
 * - pick(c, final): a colour made in the box; `final` once a drag ends or a field is left (the tool's step to undo).
 * - id: the prefix of the controls' ids ('color' gives colorMore, colorR, colorG, colorB, colorDrop).
 * - holdKeys: what is typed in the fields stays there, rather than reaching the tool's own keys.
 * - eyedrop(done): the eyedropper, for a tool that has one: picking starts, and done('#RRGGBB') or done(null) when it
 *   ends. eyedropStop(): it ends early, the button pressed again.
 * Returns { more, box, setFrom(c), sync(c) }: setFrom moves the box to a colour; sync makes c the custom colour shown,
 * for a colour the tool got some other way.
 */
export function customColour({ state, pick, id = 'color', holdKeys = false, eyedrop = null, eyedropStop = null }) {
  const more = el('button', 'swatch custom');
  more.type = 'button';
  more.id = id + 'More';
  more.setAttribute('aria-label', T('自定义颜色'));
  more.setAttribute('aria-expanded', String(state.open));
  const paintMore = () => {
    if (state.colour) {
      more.style.setProperty('--c', state.colour);
      more.classList.add('has');
    }
  };
  paintMore();
  const box = el('div', 'cp' + (state.open ? ' on' : '')),
    inner = el('div', 'cp-in');
  const sq = el('div', 'cp-sq'),
    sqKnob = el('i', 'cp-knob'),
    hue = el('div', 'cp-hue'),
    hueKnob = el('i', 'cp-knob');
  sq.appendChild(sqKnob);
  hue.appendChild(hueKnob);
  const nums = el('div', 'cp-nums');
  const fields = ['R', 'G', 'B'].map((n) => {
    const w = el('label', 'cp-num'),
      i = document.createElement('input');
    i.type = 'number';
    i.min = 0;
    i.max = 255;
    i.id = id + n;
    i.setAttribute('aria-label', n);
    w.append(el('span', '', n), i);
    nums.appendChild(w);
    return i;
  });
  let drop = null;
  if (eyedrop) {
    // the eyedropper: pressed while it waits for a click on what the tool shows
    nums.classList.add('has-drop');
    drop = el('button', 'tb cp-drop');
    drop.type = 'button';
    drop.id = id + 'Drop';
    drop.innerHTML = icon('pipette');
    drop.setAttribute('aria-label', T('取色'));
    drop.dataset.tip = T('取色');
    drop.setAttribute('aria-pressed', 'false');
    drop.addEventListener('mousedown', (e) => e.preventDefault());
    drop.addEventListener('click', () => {
      sound();
      if (drop.getAttribute('aria-pressed') === 'true') {
        if (eyedropStop) eyedropStop();
        return;
      }
      drop.setAttribute('aria-pressed', 'true');
      eyedrop((c) => {
        drop.setAttribute('aria-pressed', 'false');
        if (c) take(c);
      });
    });
    nums.appendChild(drop);
  }
  inner.append(sq, hue, nums);
  box.appendChild(inner);
  let H = 0,
    S = 0,
    V = 0;
  const show = (fromFields) => {
    const rgb = fromHsv(H, S, V);
    sq.style.setProperty('--h', H);
    sqKnob.style.left = S * 100 + '%';
    sqKnob.style.top = (1 - V) * 100 + '%';
    sqKnob.style.background = toHex(...rgb);
    hueKnob.style.left = H / 3.6 + '%';
    hueKnob.style.background = `hsl(${H} 100% 50%)`;
    if (!fromFields)
      fields.forEach((f, i) => {
        f.value = Math.round(rgb[i]);
      });
  };
  function setFrom(c) {
    const [h, a, b] = toHsv(...fromHex(c));
    if (a) H = h;
    S = a;
    V = b;
    show();
  }
  // a colour from outside the box (the eyedropper's) is the custom colour as it is
  const take = (c) => {
    state.colour = c;
    paintMore();
    setFrom(c);
    pick(c, true);
  };
  const emit = (final) => {
    const c = toHex(...fromHsv(H, S, V));
    state.colour = c;
    paintMore();
    pick(c, final);
  };
  const dragOn = (node, onMove) => {
    node.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      node.setPointerCapture(e.pointerId);
      onMove(e);
      emit(false);
    });
    node.addEventListener('pointermove', (e) => {
      if (node.hasPointerCapture(e.pointerId)) {
        onMove(e);
        emit(false);
      }
    });
    node.addEventListener('pointerup', () => emit(true));
  };
  dragOn(sq, (e) => {
    const r = sq.getBoundingClientRect();
    S = clamp((e.clientX - r.left) / r.width, 0, 1);
    V = 1 - clamp((e.clientY - r.top) / r.height, 0, 1);
    show();
  });
  dragOn(hue, (e) => {
    const r = hue.getBoundingClientRect();
    H = clamp((e.clientX - r.left) / r.width, 0, 0.9999) * 360;
    show();
  });
  fields.forEach((f) => {
    const read = () => {
      const [h, a, b] = toHsv(...fields.map((i) => clamp(+i.value || 0, 0, 255)));
      if (a) H = h;
      S = a;
      V = b;
      show(true);
    };
    f.addEventListener('input', () => {
      read();
      emit(false);
    });
    f.addEventListener('change', () => {
      read();
      show();
      emit(true);
    });
    if (holdKeys) f.addEventListener('keydown', (e) => e.stopPropagation());
  });
  more.addEventListener('mousedown', (e) => e.preventDefault());
  more.addEventListener('click', () => {
    sound();
    state.open = !state.open;
    box.classList.toggle('on', state.open);
    more.setAttribute('aria-expanded', String(state.open));
    if (!state.open && drop && drop.getAttribute('aria-pressed') === 'true' && eyedropStop) eyedropStop();
    if (state.open && state.colour) {
      setFrom(state.colour);
      pick(state.colour, true);
    }
  });
  return {
    more,
    box,
    setFrom,
    sync(c) {
      if (!c || c === state.colour) return;
      state.colour = c;
      paintMore();
      setFrom(c);
    },
  };
}

/**
 * A row of colours with the custom colour at its end, as Image's and PDF's panels have it: `colours` are '#RRGGBB',
 * `cur` the one in use now (any other is the custom colour). pick(c, final) as customColour's. Returns the row and its
 * box together, for the panel.
 */
export function swatchRow({ colours, cur, pick, state, id, holdKeys, eyedrop, eyedropStop }) {
  const wrap = el('div'),
    row = el('div', 'sw-row'),
    fixed = [];
  if (!colours.includes(cur)) state.colour = cur;
  const mark = (c) => {
    fixed.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.c === c)));
    custom.more.setAttribute('aria-pressed', String(!colours.includes(c)));
  };
  colours.forEach((c) => {
    const b = el('button', 'swatch');
    b.type = 'button';
    b.dataset.c = c;
    b.style.setProperty('--c', c);
    b.setAttribute('aria-label', c);
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', () => {
      sound();
      mark(c);
      custom.setFrom(c);
      pick(c, true);
    });
    fixed.push(b);
    row.appendChild(b);
  });
  const custom = customColour({
    state,
    id,
    holdKeys,
    eyedrop,
    eyedropStop,
    pick: (c, final) => {
      mark(c);
      pick(c, final);
    },
  });
  row.appendChild(custom.more);
  wrap.append(row, custom.box);
  custom.setFrom(cur);
  mark(cur);
  return wrap;
}
