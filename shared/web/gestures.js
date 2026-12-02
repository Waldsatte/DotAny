// The trackpad, as the Mac's own programs read it. WKWebView gives a two-finger scroll as `wheel`
// events (the system's momentum included, in pixels), and a pinch or a rotation as WebKit's own `gesturestart`,
// `gesturechange`, `gestureend` (`scale` and `rotation` since the gesture began). The smart zoom (a double tap with two
// fingers) reaches no page at all, so the program sends it as `smart-zoom` (dotany-base's smart_zoom.rs). WheelEvent
// says nothing of phases (began, momentum, ended), so what needs them is read from the events' shape and timing, by the
// small pieces below that know no page: they are fed the events and answer, so a test can feed them recorded
// sequences and run them on any system.
//
// Everything here is for the Mac only: a tool calls these behind `platform === 'mac'`, and on Windows they are not
// used (a Windows precision touchpad's pinch is a `wheel` with ctrlKey, which the tools take as it is).
import { platform } from './keys.js';

export const mac = platform === 'mac';

/**
 * Whether a wheel event came from a trackpad (or a Magic Mouse's surface: both scroll in pixels, with momentum) or from
 * a mouse's wheel. On the Mac (macOS 27, WKWebView) WebKit gives a trackpad's pixels as they come, and a wheel's lines as 40 pixels a line,
 * the line counted as the system counts it, in 65536ths. The system's acceleration counts a wheel's turn in steps of
 * 6554 of those (a tenth of a line), so a notch is a whole number of 4.000244140625 pixels, never a whole number of
 * pixels; a wheel without acceleration gives whole lines, 40 pixels each. A trackpad's first event is a few whole
 * pixels, often with a sideways part. So: a mouse when the event is straight up or down and a whole number of those
 * steps or of lines; a trackpad otherwise. One stream keeps what its first event decided (a trackpad's gesture and its
 * momentum can pass through a value that looks like a notch); a pause of `gap` ms starts a new one.
 */
export const NOTCH = (6554 / 65536) * 40;
export const isNotch = (dy) => {
  const steps = (d, size) => Math.abs(d / size - Math.round(d / size)) * size < 1e-6;
  return dy !== 0 && (steps(dy, NOTCH) || steps(dy, 40));
};
export function wheelSource({ gap = 300 } = {}) {
  let last = -Infinity,
    kind = null;
  return (e, now = e.timeStamp) => {
    const fresh = now - last > gap;
    last = now;
    if (!fresh && kind) return kind;
    kind = e.deltaMode !== 0 || (e.deltaX === 0 && isNotch(e.deltaY)) ? 'mouse' : 'trackpad';
    return kind;
  };
}

/**
 * A scroll the system didn't do. Some programs that remap the mouse send its wheel as a trackpad's scroll, with
 * gesture phases the hardware never had (Mos's "simulate trackpad" option, for one). With that on, the wheel has been
 * seen to scroll nothing at all in an element that scrolls by itself (overflow: auto); why is not known for sure. This
 * decides, per stream of wheel events, whether the system is scrolling: a stream starts after a pause of `gap` ms; if
 * the scroller hasn't moved `wait` ms into it although the wheel asked it to, the system isn't going to, and from then
 * on the stream is scrolled by hand, what it asked for while waiting included. A stream the system scrolls (any
 * movement at all) is left to it to the end.
 *
 * `wheel(dx, dy, now)` for each event, `frame(movedX, movedY, now)` once a frame with how far the scroller moved since
 * the last frame (not counting what was scrolled by hand); it answers [x, y] to scroll by hand, or null.
 */
export function wheelRescue({ gap = 300, wait = 100 } = {}) {
  let last = -Infinity,
    start = 0,
    mode = 'unsure',
    owedX = 0,
    owedY = 0;
  return {
    wheel(dx, dy, now) {
      if (now - last > gap) {
        start = now;
        mode = 'unsure';
        owedX = owedY = 0;
      }
      last = now;
      if (mode === 'system') return;
      owedX += dx;
      owedY += dy;
    },
    frame(movedX, movedY, now) {
      if (mode === 'system') return null;
      if (movedX || movedY) {
        mode = 'system';
        owedX = owedY = 0;
        return null;
      }
      if (mode === 'unsure') {
        if (now - start < wait || (!owedX && !owedY)) return null;
        mode = 'hand';
      }
      if (!owedX && !owedY) return null;
      const out = [owedX, owedY];
      owedX = owedY = 0;
      return out;
    },
  };
}

/**
 * `wheelRescue` on an element that scrolls by itself (overflow: auto), on the Mac only. While the system scrolls it,
 * this does nothing. Wheel events a scrolling child takes, or that a handler has already taken (preventDefault: a zoom,
 * say), or that come with Ctrl or ⌘ held, are not counted. Returns a function that stops it.
 */
export function rescueScroll(scroller, { gap, wait } = {}) {
  if (!mac) return () => {};
  const quiet = gap ?? 300,
    rescue = wheelRescue({ gap: quiet, wait });
  let raf = 0,
    x0 = 0,
    y0 = 0,
    lastWheel = -Infinity;
  // a child that scrolls by itself on that axis (a list inside the pages, say) gets the wheel first
  const childScrolls = (target, dx, dy) => {
    for (let n = target; n && n !== scroller; n = n.parentElement) {
      if (!(n instanceof Element)) continue;
      const s = getComputedStyle(n);
      if (dy && /auto|scroll/.test(s.overflowY) && n.scrollHeight > n.clientHeight) return true;
      if (dx && /auto|scroll/.test(s.overflowX) && n.scrollWidth > n.clientWidth) return true;
    }
    return false;
  };
  // one look a frame for as long as a stream lasts: a single notch sends one event and then nothing, and still has to
  // be scrolled once `wait` has passed
  const look = () => {
    if (raf || performance.now() - lastWheel > quiet) return;
    x0 = scroller.scrollLeft;
    y0 = scroller.scrollTop;
    raf = requestAnimationFrame(() => {
      raf = 0;
      const by = rescue.frame(scroller.scrollLeft - x0, scroller.scrollTop - y0, performance.now());
      if (by) scroller.scrollBy({ left: by[0], top: by[1], behavior: 'instant' });
      look();
    });
  };
  const onWheel = (e) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey) return;
    const k = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? scroller.clientHeight : 1,
      dx = e.deltaX * k,
      dy = e.deltaY * k;
    if (childScrolls(e.target, dx, dy)) return;
    lastWheel = performance.now();
    rescue.wheel(dx, dy, lastWheel);
    look();
  };
  scroller.addEventListener('wheel', onWheel, { passive: true });
  return () => {
    scroller.removeEventListener('wheel', onWheel);
    cancelAnimationFrame(raf);
  };
}

/**
 * One page per swipe, as Books turns them: the swipe's deltas add up, and once past `distance` pixels it turns one
 * page (+1 forward: fingers moving left or up, the content following them). The rest of that swipe and all its
 * momentum turn nothing. The next swipe is told by a pause (no event for `quiet` ms) or, when it comes while the
 * momentum is still dying away, by deltas that grow again (momentum only ever slows down).
 */
export function swipeTurns({ distance = 60, quiet = 160, axis = 'x' } = {}) {
  let sum = 0,
    last = -Infinity,
    spent = false,
    low = Infinity;
  return (dx, dy, now) => {
    const d = axis === 'x' ? dx : axis === 'y' ? dy : Math.abs(dx) >= Math.abs(dy) ? dx : dy,
      size = Math.abs(d);
    if (now - last > quiet || (spent && size > 4 && size > low * 2.5)) {
      sum = 0;
      spent = false;
      low = Infinity;
    }
    last = now;
    if (spent) {
      low = Math.min(low, size);
      return 0;
    }
    sum += d;
    if (Math.abs(sum) < distance) return 0;
    spent = true;
    low = size;
    return Math.sign(sum);
  };
}

/**
 * A rotation turns the picture a quarter once per gesture, when the fingers have turned past `threshold` degrees
 * (Preview turns in quarters too). WebKit's `rotation` is in degrees since the gesture began, clockwise positive.
 */
export function quarterTurns({ threshold = 30 } = {}) {
  let done = false;
  return {
    begin() {
      done = false;
    },
    /** +1 a quarter clockwise, -1 counter-clockwise, 0 nothing (yet, or any more this gesture) */
    change(rotation) {
      if (done || Math.abs(rotation) < threshold) return 0;
      done = true;
      return Math.sign(rotation);
    },
  };
}

/**
 * The pinch, from WebKit's gesture events: `begin(x, y)` as the fingers land, `zoom(factor, x, y)` with the factor since
 * the last change (so a tool multiplies its zoom by it, about the fingers' middle), `rotate(degrees)` with the rotation
 * since the gesture began, `end()`. Nothing of it on Windows (no such events there). Returns a function that stops it.
 */
export function pinch(target, { begin, zoom, rotate, end } = {}) {
  if (!mac) return () => {};
  let scale = 1;
  const start = (e) => {
    e.preventDefault();
    scale = 1;
    begin?.(e.clientX, e.clientY);
  };
  const change = (e) => {
    e.preventDefault();
    const s = e.scale || 1;
    if (s !== scale) zoom?.(s / scale, e.clientX, e.clientY);
    scale = s;
    if (e.rotation) rotate?.(e.rotation);
  };
  const stop = (e) => {
    e.preventDefault();
    end?.();
  };
  target.addEventListener('gesturestart', start);
  target.addEventListener('gesturechange', change);
  target.addEventListener('gestureend', stop);
  return () => {
    target.removeEventListener('gesturestart', start);
    target.removeEventListener('gesturechange', change);
    target.removeEventListener('gestureend', stop);
  };
}
