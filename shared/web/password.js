// A file with a password: asked for before it opens, and kept, changed or taken off on the save card.
//
// openWithPassword(open, heading): `open(password)` is the tool's open with a password (null the first time); it
// answers { status: 'password', wrong } while the file needs one. The person is asked (askPassword, with `heading`)
// until the file opens or the card is cancelled, which answers { status: 'abandoned' }. What it answers then carries the
// password that opened it as `password` (null for a file without one). A job (the `dotany` command) asks nobody: it
// tries the password the command gave, once, and otherwise answers the 'password' status as it came.
//
// askPassword(title, wrong): the family's ask card (`.ask`) with an underlined field for the password, Cancel and
// Unlock. It answers the password typed, or null when cancelled. `wrong`: the last one didn't open the file, said under
// the field. The field is a plain input, not Inkfall's drawn text, so the password is never drawn as letters.
//
// passwordLock(): the save card's lock (shell/save-as.js puts it at the end of the file name's line) and the field it
// opens under that line. show(state, moving) is called whenever the format changes: `state` is the tool's
// { on, value, placeholder?, held? } for a format that can carry a password, read and written here so the tool keeps
// what was chosen for the next card, or null (no lock; the field folds away). held(): the tool's own first step when the
// lock is pressed, true when it took the press (PDF asks for a file's permissions password). Enter in the field presses
// Save.

import { app, el, sound } from './shared.js';
import { T } from './i18n.js';
import { used } from './keys.js';

let wrap = null,
  title,
  field,
  input,
  note,
  bCancel,
  bOpen,
  answer = null,
  back = null;

function build() {
  wrap = el('div', 'ask-wrap pw-wrap');
  wrap.id = 'passwordAsk';
  wrap.setAttribute('role', 'alertdialog');
  wrap.setAttribute('aria-modal', 'true');
  const box = el('div', 'ask'),
    row = el('div', 'ask-row');
  title = el('p', 'ask-title dyn');
  field = el('span', 'pw-in');
  input = document.createElement('input');
  input.type = 'password';
  input.id = 'passwordText';
  input.autocomplete = 'off';
  input.spellcheck = false;
  field.appendChild(input);
  note = el('p', 'pw-note dyn');
  note.setAttribute('aria-live', 'polite');
  bCancel = el('button', 'btn soft dyn');
  bOpen = el('button', 'btn primary dyn');
  bCancel.type = bOpen.type = 'button';
  bCancel.id = 'passwordCancel';
  bOpen.id = 'passwordOpen';
  row.append(el('i', 'ask-gap'), bCancel, bOpen);
  box.append(title, field, note, row);
  wrap.appendChild(box);
  document.body.appendChild(wrap);
  // laid out once while hidden, so the very first card fades and rises in like every later one
  wrap.getBoundingClientRect();
  bCancel.addEventListener('click', () => {
    sound();
    done(null);
  });
  bOpen.addEventListener('click', () => {
    sound();
    done(input.value);
  });
  wrap.addEventListener('keydown', (e) => {
    // the tool's own keys wait while the card is up
    e.stopPropagation();
    if (e.key === 'Escape') {
      used(e);
      sound();
      done(null);
    } else if (e.key === 'Enter' && e.target === input) {
      used(e);
      sound();
      done(input.value);
    } else if (e.key === 'Tab') wrap.classList.add('tabbing');
  });
}

function done(v) {
  wrap.classList.remove('on');
  input.value = '';
  const f = answer;
  answer = null;
  if (back && back.isConnected && back.focus) back.focus({ preventScroll: true });
  back = null;
  if (f) f(v);
}

/** Whether the card is up. */
export const passwordAsking = () => !!wrap && wrap.classList.contains('on');

let toState = null;
/** fn(asking): told when openWithPassword starts and stops asking, so the window's state can say it isn't reading. */
export function passwordState(fn) {
  toState = fn;
}

export function askPassword(heading, wrong) {
  if (!wrap) build();
  // a card still up answers no to the question it asked
  if (answer) done(null);
  title.textContent = T(heading);
  input.placeholder = T('密码::打开有密码的文件');
  input.setAttribute('aria-label', T('密码::打开有密码的文件'));
  note.textContent = wrong ? T('密码不正确，请重新输入。::打开有密码的文件') : '';
  note.classList.toggle('bad', !!wrong);
  bCancel.textContent = T('取消');
  bOpen.textContent = T('解锁::打开有密码的文件');
  back = document.activeElement;
  wrap.classList.remove('tabbing');
  wrap.classList.add('on');
  setTimeout(() => input.focus(), 30);
  return new Promise((ok) => {
    answer = ok;
  });
}

// Lucide (ISC): lock, lock-open, eye, eye-off
const SVG = (d) => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
const BODY = '<rect width="18" height="11" x="3" y="11" rx="2" ry="2" />';
const LOCKED = SVG(BODY + '<path d="M7 11V7a5 5 0 0 1 10 0v4" />'),
  OPEN = SVG(BODY + '<path d="M7 11V7a5 5 0 0 1 9.9-1" />'),
  EYE = SVG(
    '<path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" /><circle cx="12" cy="12" r="3" />'
  ),
  EYE_OFF = SVG(
    '<path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49" /><path d="M14.084 14.158a3 3 0 0 1-4.242-4.242" /><path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143" /><path d="m2 2 20 20" />'
  );

export function passwordLock() {
  const lock = el('button', 'pw-lock'),
    slot = el('div', 'pw-slot'),
    line = el('div', 'pw-line'),
    i = document.createElement('input'),
    eye = el('button', 'pw-eye');
  let state = null;
  lock.type = 'button';
  lock.id = 'passLock';
  i.type = 'password';
  i.id = 'passInput';
  i.autocomplete = 'new-password';
  i.spellcheck = false;
  eye.type = 'button';
  eye.id = 'passEye';
  line.append(i, eye);
  slot.appendChild(line);
  const hidden = () => {
    i.type = 'password';
    eye.innerHTML = EYE;
  };
  // what the lock and the field show for `state`
  const draw = () => {
    const can = !!state,
      on = can && !!state.on;
    lock.classList.toggle('none', !can);
    lock.tabIndex = can ? 0 : -1;
    lock.setAttribute('aria-hidden', String(!can));
    lock.setAttribute('aria-pressed', String(on));
    lock.innerHTML = on ? LOCKED : OPEN;
    slot.classList.toggle('on', on);
    slot.setAttribute('aria-hidden', String(!on));
    i.tabIndex = eye.tabIndex = on ? 0 : -1;
    if (!on) hidden();
  };
  lock.addEventListener('mousedown', (e) => e.preventDefault());
  lock.addEventListener('click', (e) => {
    e.preventDefault();
    if (!state) return;
    sound();
    // the tool's own first step (PDF: a file that limits what can be done gives its permissions password first)
    if (state.held && state.held()) return;
    state.on = !state.on;
    draw();
    if (state.on) setTimeout(() => i.focus(), 30);
    else i.blur();
  });
  i.addEventListener('input', () => {
    if (state) state.value = i.value;
  });
  i.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      document.getElementById('saveAsConfirm').click();
    }
  });
  eye.addEventListener('mousedown', (e) => e.preventDefault());
  eye.addEventListener('click', () => {
    sound();
    const show = i.type === 'password';
    i.type = show ? 'text' : 'password';
    eye.innerHTML = show ? EYE_OFF : EYE;
  });
  hidden();
  return {
    lock,
    slot,
    show(next, moving) {
      state = next || null;
      const word = T('设置密码::另存为');
      lock.setAttribute('aria-label', word);
      lock.dataset.tip = word;
      i.setAttribute('aria-label', T('密码::另存为'));
      i.placeholder = (state && state.placeholder) || T('输入密码::另存为');
      eye.setAttribute('aria-label', T('显示密码::另存为'));
      if (state) i.value = state.value || '';
      // as the card opens, it is already as it will be: nothing moves in a card that isn't there yet
      if (!moving) {
        lock.classList.add('still');
        slot.classList.add('still');
      }
      draw();
      if (!moving) {
        void slot.offsetHeight;
        lock.classList.remove('still');
        slot.classList.remove('still');
      }
    },
  };
}

/** The password a save writes: the lock's, when it is shut and has one. */
export const passwordFor = (state) => (state.on && state.value ? state.value : null);

export async function openWithPassword(open, heading) {
  let password = null,
    tried = false,
    r = await open(null);
  while (r && r.status === 'password') {
    if (app.job) {
      const given = app.job.args && app.job.args.password;
      if (tried || typeof given !== 'string') return r;
      tried = true;
      password = given;
    } else {
      if (toState) toState(true);
      password = await askPassword(heading, !!r.wrong);
      if (toState) toState(false);
      if (password == null) return { status: 'abandoned' };
    }
    r = await open(password);
  }
  return r ? { ...r, password } : r;
}
