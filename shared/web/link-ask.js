// Before a web address goes to the system's browser: one question, with the address written out in full, so a link
// whose words name one place and whose address another is seen before it is followed. It is the family's ask card
// (`.ask`, as the close prompt draws it): the question, the address under it, and Cancel and Open as two equal
// buttons across the card.
//
// openLink(url, open): `open(url)` runs once Open is pressed. A place that already shows the address beside an Open of
// its own (PDF's link bar, Text's link card) opens it without this. linkAsking() says whether the card is up.
import { el, sound } from './shared.js';
import { T } from './i18n.js';
import { used } from './keys.js';

let wrap = null,
  title,
  addr,
  bCancel,
  bOpen,
  pending = null,
  back = null;

function build() {
  wrap = el('div', 'ask-wrap link-ask');
  wrap.id = 'linkAsk';
  wrap.setAttribute('role', 'alertdialog');
  wrap.setAttribute('aria-modal', 'true');
  const box = el('div', 'ask'),
    row = el('div', 'ask-row even');
  title = el('p', 'ask-title dyn');
  addr = el('p', 'ask-addr dyn');
  bCancel = el('button', 'btn soft dyn');
  bOpen = el('button', 'btn primary dyn');
  bCancel.type = bOpen.type = 'button';
  bCancel.id = 'linkAskCancel';
  bOpen.id = 'linkAskOpen';
  row.append(bCancel, bOpen);
  box.append(title, addr, row);
  wrap.appendChild(box);
  document.body.appendChild(wrap);
  // laid out once while hidden, so the very first card fades and rises in like every later one
  wrap.getBoundingClientRect();
  bCancel.addEventListener('click', () => {
    sound();
    close(false);
  });
  bOpen.addEventListener('click', () => {
    sound();
    close(true);
  });
  wrap.addEventListener('keydown', (e) => {
    // the tool's own keys wait while the card is up
    e.stopPropagation();
    if (e.key === 'Escape') {
      used(e);
      sound();
      close(false);
      return;
    }
    if (e.key !== 'Tab') return;
    wrap.classList.add('tabbing');
    e.preventDefault();
    (document.activeElement === bOpen ? bCancel : bOpen).focus();
  });
}

function close(go) {
  wrap.classList.remove('on');
  const run = pending;
  pending = null;
  if (back && back.isConnected && back.focus) back.focus({ preventScroll: true });
  back = null;
  if (go && run) run();
}

/** Whether the card is up: a tool that takes keys before anything else (a slideshow) leaves them to it meanwhile. */
export const linkAsking = () => !!wrap && wrap.classList.contains('on');

export function openLink(url, open) {
  if (!wrap) build();
  title.textContent = T('在浏览器中打开此链接？');
  bCancel.textContent = T('取消');
  bOpen.textContent = T('打开::链接');
  // the whole address, on one line; one too long for it ends in "…" and shows in full on hover
  addr.textContent = url;
  addr.title = url;
  pending = () => open(url);
  back = document.activeElement;
  wrap.classList.remove('tabbing');
  wrap.classList.add('on');
  bOpen.focus();
}
