// A question before something that can't be taken back, on the family's ask card (`.ask`, as the close prompt draws it):
// what is asked, what follows from it, and Cancel beside the button that goes on.
import { el, sound } from '@dotany/web/shared.js';
import { T } from '@dotany/web/i18n.js';
import { used } from '@dotany/web/keys.js';

let wrap = null,
  title,
  note,
  bNo,
  bYes,
  answer = null,
  back = null;

function build() {
  wrap = el('div', 'ask-wrap');
  wrap.id = 'sureAsk';
  wrap.setAttribute('role', 'alertdialog');
  wrap.setAttribute('aria-modal', 'true');
  const box = el('div', 'ask'),
    row = el('div', 'ask-row even');
  title = el('p', 'ask-title dyn');
  note = el('p', 'ask-note dyn');
  bNo = el('button', 'btn soft dyn');
  bYes = el('button', 'btn primary dyn');
  bNo.type = bYes.type = 'button';
  bNo.id = 'sureNo';
  bYes.id = 'sureYes';
  row.append(bNo, bYes);
  box.append(title, note, row);
  wrap.appendChild(box);
  document.body.appendChild(wrap);
  // laid out once while hidden, so the very first card fades and rises in like every later one
  wrap.getBoundingClientRect();
  bNo.addEventListener('click', () => done(false));
  bYes.addEventListener('click', () => done(true));
  wrap.addEventListener('keydown', (e) => {
    // the window's own keys wait while the card is up
    e.stopPropagation();
    if (e.key === 'Escape') {
      used(e);
      done(false);
    } else if (e.key === 'Tab') {
      wrap.classList.add('tabbing');
      e.preventDefault();
      (document.activeElement === bYes ? bNo : bYes).focus();
    }
  });
}
function done(v) {
  if (!answer) return;
  sound();
  wrap.classList.remove('on');
  const said = answer;
  answer = null;
  // the page itself takes no focus back: left on the hidden card, the keys would never reach the window again
  document.activeElement?.blur();
  if (back && back.isConnected && back.focus) back.focus({ preventScroll: true });
  back = null;
  said(v);
}
/** Asks it; answers true once the button that goes on is pressed. Each word is the Chinese of the tables. */
export function sure({ question, follows, yes }) {
  if (!wrap) build();
  if (answer) done(false);
  title.textContent = T(question);
  note.textContent = T(follows);
  bNo.textContent = T('取消');
  bYes.textContent = T(yes);
  back = document.activeElement;
  wrap.classList.remove('tabbing');
  wrap.classList.add('on');
  bYes.focus();
  return new Promise((ok) => {
    answer = ok;
  });
}
