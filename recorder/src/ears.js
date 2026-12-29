// How loud each source has been, a hundred times a second, on the page's own clock, for the lines the sources send to
// the middle. The program tells it in small batches; what is shown is a tenth of a second old, so that a batch that comes
// late is still in time.
const HOPS = 100;
const KEEP = 40 * HOPS; // the longest line on the widest screen shows less than this
const LAG = 0.12;
const UP = 1 / HOPS / 0.018; // as a studio meter: up at once, down gently
const DOWN = 1 / HOPS / 0.045;

/** The page's clock, in seconds. */
export const world = () => performance.now() / 1000 + 1;

const heard = new Map();
const ear = (id) => {
  let e = heard.get(id);
  if (!e) heard.set(id, (e = { v: [new Float32Array(KEEP), new Float32Array(KEEP)], head: -1, now: [0, 0], top: 0 }));
  return e;
};
export const forget = (id) => heard.delete(id);

/** Takes in what a source was since the last time: `get(i, side)` for each of `n` hundredths of a second, 0 to 1. */
export function hear(id, n, get) {
  const e = ear(id),
    due = Math.floor(world() * HOPS);
  // after a rest (the window was hidden, the program was slow) it goes on from now, with silence between
  if (Math.abs(due - n - e.head) > 12) {
    const from = Math.max(e.head, due - n - KEEP);
    for (let h = from + 1; h <= due - n; h++) e.v.forEach((v) => (v[((h % KEEP) + KEEP) % KEEP] = 0));
    e.head = due - n;
  }
  e.top = 0;
  for (let i = 0; i < n; i++) {
    e.head++;
    for (const side of [0, 1]) {
      const x = get(i, side);
      e.top = Math.max(e.top, x);
      e.now[side] += (x - e.now[side]) * Math.min(1, x > e.now[side] ? UP : DOWN);
      e.v[side][e.head % KEEP] = e.now[side];
    }
  }
}

/** How loud a source was at a moment of the page's clock, one side of it (0 left, 1 right). */
export function swell(id, side, at) {
  const e = heard.get(id);
  if (!e) return 0;
  const p = (at - LAG) * HOPS,
    i = Math.floor(p),
    f = p - i;
  if (i < 0 || i > e.head || i <= e.head - KEEP) return 0;
  const a = e.v[side][i % KEEP];
  return i === e.head ? a : a + (e.v[side][(i + 1) % KEEP] - a) * f;
}

/** How loud it is now; nothing when nothing has been heard of it for a while. */
export function level(id) {
  const e = heard.get(id);
  return e && world() * HOPS - e.head < 30 ? e.top : 0;
}
