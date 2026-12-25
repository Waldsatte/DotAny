// Settings › Editing: the name new Word comments are signed with, as Word's own user name; empty signs with the
// account's name. A button that says the name, and in its place the family's underline field once it is pressed: Enter
// or a press elsewhere keeps what is typed, Escape leaves it as it was.
import { el, store, sound } from '@dotany/web/shared.js';
import { inkfall } from '@dotany/web/inkfall-input.js';
import { T } from './i18n.js';
import { shell } from './shell.js';
import { AUTHOR_KEY, accountName } from './doc-comments.js';

/** Puts the row on the page, over its switches. */
export function setupAuthorRow(page) {
  const row = el('div', 'row lang-row'),
    words = el('span', 'row-t'),
    btn = el('button', 'btn soft lang-pick'),
    now = el('span', 'dyn'),
    field = el('label', 'field author-field'),
    box = el('span', 'field-in'),
    input = document.createElement('input');
  btn.type = 'button';
  btn.id = 'commentAuthor';
  btn.append(now);
  input.type = 'text';
  input.spellcheck = false;
  input.autocomplete = 'off';
  input.setAttribute('aria-label', '批注署名');
  box.append(input);
  field.append(box);
  field.hidden = true;
  words.append(el('b', '', '批注署名'));
  row.append(words, btn, field);
  page.insertBefore(row, page.querySelector(':scope > .row[role="switch"]'));
  shell.translates(row);
  inkfall(input);

  let account = '';
  const show = () => {
    now.textContent = String(store.get(AUTHOR_KEY) || '') || account;
    btn.setAttribute('aria-label', T('批注署名') + ' ' + now.textContent);
  };
  const end = (keep) => {
    if (field.hidden) return;
    if (keep) store.set(AUTHOR_KEY, input.value.trim() || null);
    field.hidden = true;
    btn.hidden = false;
    show();
  };
  btn.addEventListener('mousedown', (e) => e.preventDefault());
  btn.addEventListener('click', () => {
    sound();
    input.value = String(store.get(AUTHOR_KEY) || '');
    input.placeholder = account;
    btn.hidden = true;
    field.hidden = false;
    input.focus();
    input.select();
  });
  // the settings keep the document's caret by holding on to every press; this field takes its own, and a press
  // elsewhere in the panel, which leaves the focus where it is, ends it
  field.addEventListener('mousedown', (e) => e.stopPropagation());
  document.addEventListener('pointerdown', (e) => field.contains(e.target) || end(true), true);
  input.addEventListener('blur', () => end(true));
  input.addEventListener('keydown', (e) => {
    // Enter and Escape of an input method choose a word
    if (e.isComposing || (e.key !== 'Enter' && e.key !== 'Escape')) return;
    e.preventDefault();
    e.stopPropagation();
    end(e.key === 'Enter');
  });
  accountName().then((name) => {
    account = name;
    show();
  });
  shell.onSettings(show);
  shell.onLang(show);
  show();
}
