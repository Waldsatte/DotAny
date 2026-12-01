// The steps of a page's zoom and how the wheel reaches them, apart from any page so a test can run them anywhere
// (page-zoom.js puts them to work).
// the steps a browser takes
export const STEPS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
// a mouse's notch is 100 pixels on Windows; a touchpad's pinch comes in small pieces that add up to a step
const PER_STEP = 50;
const LINE = 40;

/** The step after (or before, `dir` < 0) `z`; a level between two steps goes to the next one that way. */
export function nextStep(z, dir) {
  if (dir > 0) return STEPS.find((s) => s > z + 1e-6) ?? STEPS[STEPS.length - 1];
  return [...STEPS].reverse().find((s) => s < z - 1e-6) ?? STEPS[0];
}

/** A stored level, or 1 when there is none or it is not one this can show. */
export function storedLevel(v) {
  const n = Number(v);
  return Number.isFinite(n) && n >= STEPS[0] && n <= STEPS[STEPS.length - 1] ? n : 1;
}

/**
 * The Ctrl and wheel's deltas, added up into whole steps: a notch is a step, a pinch takes several of its pieces.
 * Returns +1 (larger), -1 (smaller) or 0 for each event.
 */
export function wheelSteps() {
  let sum = 0;
  return (deltaY, deltaMode = 0) => {
    sum += -deltaY * (deltaMode === 1 ? LINE : deltaMode === 2 ? PER_STEP * 4 : 1);
    if (Math.abs(sum) < PER_STEP) return 0;
    const dir = Math.sign(sum);
    sum = 0;
    return dir;
  };
}
