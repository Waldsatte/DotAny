// The bar at the pages' right edge: thin at rest, thicker under the pointer; held, it says which page is passing.
import { el } from '@dotany/web/shared.js';

const MIN = 48;
/** stage: what scrolls. top(): where the bar begins, under the top bar. label(): the page being read, '' for none.
 *  go(y, glide): scroll there. */
export function scrollBar({ stage, content, top, label, go }) {
  const bar = el('div', 'sc'),
    thumb = el('i', 'sc-th'),
    no = el('span', 'sc-no');
  bar.setAttribute('aria-hidden', 'true');
  bar.append(thumb, no);
  let room = 0,
    size = 0,
    far = 0,
    held = null;
  const place = () => {
    const y = far > 0 ? Math.min(1, stage.scrollTop / far) * (room - size) : 0;
    thumb.style.transform = `translateY(${y}px)`;
    no.style.transform = `translateY(${y + size / 2}px) translateY(-50%)`;
    if (held != null) no.textContent = label();
    return y;
  };
  const measure = () => {
    const from = top();
    bar.style.top = from + 'px';
    far = stage.scrollHeight - stage.clientHeight;
    room = stage.offsetHeight - from - 8;
    size = Math.max(MIN, (room * stage.clientHeight) / Math.max(1, stage.scrollHeight));
    thumb.style.height = size + 'px';
    bar.classList.toggle('on', far > 1 && room > MIN * 2);
    place();
  };
  let raf = 0;
  const soon = () => {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(measure);
  };
  stage.addEventListener('scroll', () => place(), { passive: true });
  const seen = new ResizeObserver(soon);
  seen.observe(stage);
  seen.observe(content);

  const at = (e) => e.clientY - bar.getBoundingClientRect().top;
  const to = (y) => (Math.min(room - size, Math.max(0, y)) / (room - size)) * far;
  bar.addEventListener('pointerdown', (e) => {
    if (e.button) return;
    e.preventDefault();
    measure();
    const y = at(e),
      now = place();
    if (y >= now && y <= now + size) held = y - now;
    else {
      // beside the thumb: its middle comes to the pointer
      held = size / 2;
      go(to(y - held), true);
    }
    bar.setPointerCapture(e.pointerId);
    no.textContent = label();
    bar.classList.toggle('held', !!label());
    bar.classList.add('grab');
  });
  bar.addEventListener('pointermove', (e) => {
    if (held == null) return;
    go(to(at(e) - held), false);
    place();
  });
  const drop = () => {
    held = null;
    bar.classList.remove('held', 'grab');
  };
  bar.addEventListener('pointerup', drop);
  bar.addEventListener('pointercancel', drop);
  bar.addEventListener('lostpointercapture', drop);
  bar.addEventListener('wheel', (e) => stage.scrollBy(0, e.deltaY), { passive: true });
  return bar;
}
