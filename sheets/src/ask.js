// A question over the window that has to be answered before going on: the family's ask card (`.ask`, as the close
// prompt and the link question draw it) with a heading, a sentence or two, an optional list of what it is about, and
// two equal buttons across the card. Escape (or the card closed any other way) answers neither.
//
// ask({ title, html, list, no, yes }) → Promise<'yes' | 'no' | null>. `html` is already escaped; `list` is the HTML of
// the `.ask-list` items.
import { el, sound } from '@dotany/web/shared.js';
import { used } from '@dotany/web/keys.js';

let wrap = null,
  title,
  body,
  extra,
  bNo,
  bYes,
  answer = null,
  back = null;

function build() {
  wrap = el('div', 'ask-wrap sh-ask');
  wrap.id = 'sheetAsk';
  wrap.setAttribute('role', 'alertdialog');
  wrap.setAttribute('aria-modal', 'true');
  const box = el('div', 'ask'),
    row = el('div', 'ask-row even');
  title = el('p', 'ask-title dyn');
  body = el('p', 'ask-addr ask-prose dyn');
  extra = el('div');
  bNo = el('button', 'btn soft dyn');
  bYes = el('button', 'btn primary dyn');
  bNo.type = bYes.type = 'button';
  bNo.id = 'sheetAskNo';
  bYes.id = 'sheetAskYes';
  row.append(bNo, bYes);
  box.append(title, body, extra, row);
  wrap.appendChild(box);
  document.body.appendChild(wrap);
  // laid out once while hidden, so the first card fades and rises in like every later one
  wrap.getBoundingClientRect();
  bNo.addEventListener('click', () => {
    sound();
    done('no');
  });
  bYes.addEventListener('click', () => {
    sound();
    done('yes');
  });
  wrap.addEventListener('keydown', (e) => {
    // the window's own keys wait while the card is up
    e.stopPropagation();
    if (e.key === 'Escape') {
      used(e);
      sound();
      done(null);
      return;
    }
    if (e.key !== 'Tab') return;
    wrap.classList.add('tabbing');
    e.preventDefault();
    (document.activeElement === bYes ? bNo : bYes).focus();
  });
}

function done(v) {
  if (!wrap) return;
  wrap.classList.remove('on');
  const ok = answer;
  answer = null;
  if (back && back.isConnected && back.focus) back.focus({ preventScroll: true });
  back = null;
  if (ok) ok(v);
}

/** Whether a question is up. */
export const asking = () => !!answer;

/** Takes the card away, answering neither (the file it was about closed). */
export const dismissAsk = () => done(null);

export function ask(o) {
  if (!wrap) build();
  if (answer) done(null);
  title.textContent = o.title;
  body.innerHTML = o.html || '';
  extra.innerHTML = o.list ? `<ul class="ask-list">${o.list}</ul>` : '';
  bNo.textContent = o.no;
  bYes.textContent = o.yes;
  back = document.activeElement;
  wrap.classList.remove('tabbing');
  wrap.classList.add('on');
  setTimeout(() => bYes.focus({ preventScroll: true }), 30);
  return new Promise((ok) => {
    answer = ok;
  });
}
