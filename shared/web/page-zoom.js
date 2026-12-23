// The whole window larger or smaller, as a browser zooms a page: Ctrl and the wheel (or a precision touchpad's pinch,
// which arrives as the same), Ctrl+= and Ctrl+- (⌘ on the Mac), Ctrl+0 back to 100%. For a tool whose work has no
// zoom of its own (Text, Sheets): the webview's own zoom makes every CSS pixel bigger, so what the page measures and
// places stays in step with what is drawn, and the tool changes nothing else. The level is the tool's own setting,
// kept for the next window. A tool that zooms its work itself (PDF, Image) doesn't use this.
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { store } from './shared.js';
import { platform } from './keys.js';
import { wheelSource } from './gestures.js';
import { nextStep, storedLevel, wheelSteps } from './zoom-steps.js';

const KEY = 'dotany-zoom';

export function pageZoom() {
  const mac = platform === 'mac';
  let level = storedLevel(store.get(KEY));
  const webview = getCurrentWebview();
  const apply = () => webview.setZoom(level).catch(() => {});
  const set = (z) => {
    if (Math.abs(z - level) < 1e-6) return;
    level = z;
    store.set(KEY, z === 1 ? null : String(z));
    apply();
  };
  if (level !== 1) apply();

  const step = wheelSteps();
  // the Mac's wheel gives anything from 4 pixels a notch (turned slowly) to several times 40: a notch there is a step
  // whatever its size, and only a trackpad's small pieces are added up
  const source = mac ? wheelSource() : null;
  addEventListener(
    'wheel',
    (e) => {
      const notch = source?.(e) === 'mouse';
      if (!(mac ? e.metaKey : e.ctrlKey)) return;
      // the zoom, never a scroll as well
      e.preventDefault();
      e.stopImmediatePropagation();
      const dir = notch ? -Math.sign(e.deltaY) : step(e.deltaY, e.deltaMode);
      if (dir) set(nextStep(level, dir));
    },
    { passive: false, capture: true }
  );
  addEventListener(
    'keydown',
    (e) => {
      if (!(mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) || e.altKey) return;
      const k = e.code;
      const dir =
        k === 'Equal' || k === 'NumpadAdd'
          ? 1
          : k === 'Minus' || k === 'NumpadSubtract'
            ? -1
            : k === 'Digit0' || k === 'Numpad0'
              ? 0
              : null;
      if (dir === null) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      set(dir ? nextStep(level, dir) : 1);
    },
    { capture: true }
  );
  return {
    get level() {
      return level;
    },
    set,
  };
}
