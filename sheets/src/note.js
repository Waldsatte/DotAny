// A quiet note beside a cell: something typed that could be read another way, a formula that looks wrong. It never
// takes the keyboard: typing goes on, and the note waits beside the cell until one of its buttons is pressed or another
// cell is chosen. A cell a note is about carries a small mark in its corner, and the note shows when that cell is
// chosen. Anything can add what it finds with `addCheck`.
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

let host = null,
  card = null,
  now = null,
  marks = [];
const checks = [];

/**
 * host: { layer() → the element the note is placed in, rect(r, c, r2, c2) → { x, y, w, h } of the cells (file rows of
 * the sheet in view) in the layer's coordinates (null when they aren't shown), view() → { left, top, right, bottom },
 * the part of the layer in sight, sheet() → the sheet in view }.
 */
export function setupNotes(h) {
  host = h;
  card = document.createElement('div');
  card.className = 'x-note';
  card.setAttribute('role', 'status');
  // the buttons never take the focus from the cell or the editor
  card.addEventListener('mousedown', (e) => e.preventDefault());
  card.addEventListener('pointerdown', (e) => e.stopPropagation());
  return card;
}

/**
 * Shows the note beside cell (r, c) (or the range to r2, c2). o: { title, text (plain) | html (already safe),
 * actions: [[label, run], …], r2, c2 }, all in the language on screen: the first button is the main one; pressing any
 * closes the note, then runs it.
 */
export function showNote(r, c, o) {
  if (!host) return;
  now = { r, c, o };
  card.innerHTML =
    `<div class="nt"><i></i><span></span></div><p></p>`
    + `<div class="acts">${(o.actions || []).map((a, i) => `<button class="btn ${i ? 'soft' : 'primary'}" type="button" data-a="${i}">${esc(a[0])}</button>`).join('')}</div>`;
  card.querySelector('.nt span').textContent = o.title || '';
  const p = card.querySelector('p');
  if (o.html != null) p.innerHTML = o.html;
  else p.textContent = o.text || '';
  card.querySelectorAll('[data-a]').forEach((b) =>
    b.addEventListener('click', () => {
      const run = o.actions[+b.dataset.a][1];
      hideNote();
      if (run) run();
      drawMarks();
    })
  );
  const layer = host.layer();
  if (card.parentElement !== layer) layer.appendChild(card);
  place();
  card.classList.add('on');
}
/** Puts the note back beside its cell after the table moved under it (a scroll, a column made wider). */
export function place() {
  if (!now || !card) return;
  const { r, c, o } = now,
    rect = host.rect(r, c, o.r2 ?? r, o.c2 ?? c);
  if (!rect) {
    card.classList.remove('on');
    return;
  }
  const v = host.view(),
    w = card.offsetWidth || 288,
    h = card.offsetHeight || 120;
  // beside the cell, on its left when the right is out of sight; never under the dock
  let left = rect.x + rect.w + 8;
  if (left + w > v.right - 12) left = Math.max(v.left + 8, rect.x - w - 8);
  let top = rect.y;
  if (top + h > v.bottom - 8) top = Math.max(v.top + 8, v.bottom - 8 - h);
  card.style.left = left + 'px';
  card.style.top = top + 'px';
}
export function hideNote() {
  now = null;
  if (card) card.classList.remove('on');
}
export const noteShown = () => (now ? { r: now.r, c: now.c } : null);

/**
 * check: { find(sheet, r, c) → a note ({ title, text | html, actions }) for that cell or null, cells(sheet) → [[r, c], …]
 * the cells it has a note for (they get the corner mark) }. `sheet` is the sheet object. Checked in the order added.
 */
export function addCheck(check) {
  checks.push(check);
}
export function checkAt(s, r, c) {
  for (const k of checks) {
    const o = k.find(s, r, c);
    if (o) return o;
  }
  return null;
}
/** Whether cell (r, c) of sheet `s` has a note. */
export const marked = (s, r, c) => !!checkAt(s, r, c);
/** The corner marks of the sheet in view, drawn again (after an edit, a redraw, an answered note). */
export function drawMarks() {
  if (!host) return;
  marks.forEach((m) => m.remove());
  marks = [];
  const s = host.sheet();
  if (!s) return;
  const layer = host.layer();
  for (const k of checks)
    for (const [r, c] of k.cells ? k.cells(s) : []) {
      if (!k.find(s, r, c)) continue;
      const rect = host.rect(r, c, r, c);
      if (!rect) continue;
      const m = document.createElement('i');
      m.className = 'x-chk';
      m.style.left = rect.x + 'px';
      m.style.top = rect.y + 'px';
      layer.appendChild(m);
      marks.push(m);
    }
}
/** The selection moved: the chosen cell's note, if it has one. */
export function noteFor(s, r, c, one) {
  const o = one ? checkAt(s, r, c) : null;
  if (o) showNote(r, c, o);
  else hideNote();
}
