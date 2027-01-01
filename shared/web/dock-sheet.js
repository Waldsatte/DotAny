// The choices over the dock: a strip of glass that rises above its button. A few short values stand side by side (Video's
// speed); names stand one under the other, so that one of any length stays on one line in every language. A dark capsule
// slides to the chosen one. One sheet is open at a time; a press anywhere else puts it away.
import { el, reduce, sound } from './shared.js';

const sheets = [];
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/**
 * options: [value, markup] each, null for a line between two groups. now(): the chosen value; left out for a sheet of
 * things to do, which has nothing chosen and stays open for the next one. pick(value): it is chosen. quick: put away once
 * chosen. tall: one under the other. dock: what the sheet stands over. opened(): it has just opened.
 */
export function dockSheet({ id, btn, dock, options, now, pick, quick, tall, opened }) {
  const box = el('div', 'seg dock-sheet' + (tall ? ' tall' : '')),
    pl = now ? el('i', 'pl') : null;
  box.id = id;
  btn.classList.add('sheet-btn');
  if (pl) box.appendChild(pl);
  document.body.appendChild(box);
  let timer = 0;
  const btns = [];
  for (const o of options) {
    if (!o) {
      box.appendChild(el('i', 'dock-line'));
      continue;
    }
    const [value, html] = o,
      b = el('button', 'sg');
    b.type = 'button';
    b.dataset.v = value;
    b.innerHTML = html;
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', () => {
      sound();
      pick(value);
      place();
      // the capsule is seen to arrive first
      clearTimeout(timer);
      if (quick) timer = setTimeout(close, reduce ? 0 : 520);
    });
    box.appendChild(b);
    btns.push(b);
  }
  function place() {
    if (!pl) return;
    const on = btns.find((b) => b.dataset.v === String(now()));
    btns.forEach((b) => b.setAttribute('aria-pressed', String(b === on)));
    pl.style.transform = tall ? `translateY(${on.offsetTop}px)` : `translateX(${on.offsetLeft}px)`;
    if (!tall) pl.style.width = on.offsetWidth + 'px';
  }
  function close() {
    clearTimeout(timer);
    if (!box.classList.contains('on')) return false;
    box.classList.remove('on');
    btn.removeAttribute('aria-pressed');
    return true;
  }
  btn.addEventListener('click', () => {
    sound();
    if (close()) return;
    closeSheets();
    const r = btn.getBoundingClientRect(),
      w = box.offsetWidth;
    box.style.left = clamp(r.left + r.width / 2 - w / 2, 8, Math.max(8, innerWidth - w - 8)) + 'px';
    box.style.bottom = innerHeight - dock.getBoundingClientRect().top + 8 + 'px';
    // it opens with the capsule already in its place
    if (pl) {
      pl.style.transition = 'none';
      place();
      void pl.offsetWidth;
      pl.style.transition = '';
    }
    btn.setAttribute('aria-pressed', 'true');
    box.classList.add('on');
    if (opened) opened();
  });
  document.addEventListener('pointerdown', (e) => {
    if (!box.contains(e.target) && !btn.contains(e.target)) close();
  });
  const sheet = { box, btns, place, close };
  sheets.push(sheet);
  return sheet;
}
// a window of another size has its dock elsewhere
addEventListener('resize', () => closeSheets());
/** Puts away whichever is open; answers whether one was. */
export const closeSheets = () => sheets.filter((s) => s.close()).length > 0;
export const sheetOpen = () => sheets.some((s) => s.box.classList.contains('on'));
