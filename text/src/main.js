// DotAny Text: the page. The window is the family's (shell.js, createShell); each of Text's parts lives in its own module,
// and this one joins them up and opens the first file.
import './boot.js';
import { app, store } from '@dotany/web/shared.js';
import { FOLLOW } from '@dotany/web/core.js';
import { T } from './i18n.js';
import { icon, LUCIDE } from './icons.js';
import { on, windowLabel } from './backend.js';
import { shell, appEl, chrome, findBtn, scroller, closePop, saveAsBtn } from './shell.js';
import { motion, onBars, relabelBlocks, resetBar, schedulePages, syncCount, view } from './doc-editor.js';
import { createDocFind } from './doc-find.js';
import { createComments, AUTHOR_KEY, accountName } from './doc-comments.js';
import { createOutline } from './outline.js';
import { createTableFormat } from './table-format.js';
import { inkfall as fieldInk } from '@dotany/web/inkfall-input.js';
import { el, sound } from '@dotany/web/shared.js';
import { cur, renameUntitled, printFile } from './files.js';
import './save-as.js';
import './edit-job.js';
import './reading.js';
import { pageZoom } from '@dotany/web/page-zoom.js';

// Ctrl and the wheel, Ctrl+= and Ctrl+-: the whole window larger or smaller, kept for the next one
pageZoom();

app.kind = '';
app.closeSettings = () => shell.closeSettings();
app.openNew = () => shell.openNew();
app.printFile = printFile;
// the family's save card (shell.js) for Text's other parts
app.openSaveAs = (anchor, done) => shell.openSaveAs(anchor, done);
app.closeSaveAs = (quiet) => shell.closeSaveAs(quiet);
app.dlgOpen = () => shell.cardOpen;
app.saveAsBtn = saveAsBtn;
app.docFind = createDocFind({
  getView: () => view,
  el,
  ic: (n) => icon(LUCIDE[n]),
  sound,
  parent: appEl,
  before: chrome,
  T,
  onClose: () => app.focus(),
  pressed: (on_) => findBtn.setAttribute('aria-pressed', String(on_)),
});
shell.translates(app.docFind.box);
// a Word file's comments: the panel opened from the top bar, and the words they are on
app.outline = createOutline({ shell, getView: () => view, scroller });
app.comments = createComments({ shell, getView: () => view });
// a Word table's borders and shading, opened from the table's bar
app.tableFormat = createTableFormat({ shell, getView: () => view });

// ---------- the words: the family's turn them (shell.js); what Text draws itself, it draws again ----------
let codeTranslated = false;
// the code view arrives when it's first needed, and its parts are translated from then on
app.applyLang = () => {
  if (app.code && !codeTranslated) {
    codeTranslated = true;
    shell.translates(...app.code.translatable);
  }
  shell.applyLang();
};
shell.onLang(() => {
  if (motion) {
    shell.translate(motion.bub);
    shell.translate(motion.tbl);
  }
  onBars((m) => {
    shell.translate(m.bub);
    shell.translate(m.tbl);
  });
  view.dom.setAttribute('aria-label', T('正文编辑区'));
  relabelBlocks();
  app.outline.relabel();
  app.tableFormat.relabel();
  syncCount();
  resetBar();
  renameUntitled();
  if (app.docFind.isOpen()) app.docFind.sync();
  if (app.code) app.code.refresh();
  closePop();
});

// ---------- settings: the family's, with Text's own pages for saving and for comments ----------
shell.settingsPage('saving', '保存', 'language');
shell.settingRow('saving', {
  title: '实时自动保存',
  note: '开启后，停止输入片刻即自动保存至本地；关闭后，需使用 {Mod+S} 手动保存。',
  get: () => app.autoSave,
  set: (on_) => {
    store.set('dotany-autosave', on_ ? 'on' : null);
    if (on_) app.save();
    app.syncSaveBtn();
  },
});
// the name new Word comments are signed with, as Word's own user name: empty signs with the account's name, which the
// field shows until something is typed. A page of its own after Save: a settings row with the family's underline field
// under its words
const commentsPage = shell.settingsPage('comments', '批注', 'language');
{
  const row = el('div', 'row author-row'),
    words = el('span', 'row-t'),
    field = el('label', 'field cmt-field'),
    box = el('span', 'field-in'),
    input = document.createElement('input');
  input.id = 'commentAuthor';
  input.type = 'text';
  input.spellcheck = false;
  input.autocomplete = 'off';
  input.setAttribute('aria-label', '批注署名');
  box.appendChild(input);
  field.appendChild(box);
  words.append(
    el('b', '', '批注署名'),
    el('small', '', '新添加的批注与回复将以此名称署名；留空时使用系统账户名称。'),
    field
  );
  row.appendChild(words);
  commentsPage.appendChild(row);
  shell.translates(row);
  fieldInk(input);
  // the settings keep the document's caret by holding on to every press; this field takes its own
  field.addEventListener('mousedown', (e) => e.stopPropagation());
  input.addEventListener('input', () => store.set(AUTHOR_KEY, input.value.trim() || null));
  input.addEventListener('change', () => {
    input.value = input.value.trim();
  });
  accountName().then((name) => {
    input.placeholder = name;
  });
  // what is kept, each time the settings open (another window may have changed it)
  const show = () => {
    if (document.activeElement !== input) input.value = String(store.get(AUTHOR_KEY) || '');
  };
  const panel = document.querySelector('.set');
  if (panel)
    new MutationObserver(() => panel.classList.contains('on') && show()).observe(panel, {
      attributes: true,
      attributeFilter: ['class'],
    });
  show();
}

// a setting changed in another Text window, or in another program of the family (shared-settings, the shell's)
shell.onSettings(() => app.syncSaveBtn());
on('setting', ({ from, key, value }) => {
  if (from !== windowLabel && store.get(key) !== value) shell.tookSettings({ [key]: value });
});

new ResizeObserver(() => {
  if (motion) motion.relayout(FOLLOW);
  schedulePages();
}).observe(scroller);
if (document.fonts && document.fonts.ready)
  document.fonts.ready.then(() => {
    resetBar();
    schedulePages();
    if (motion) motion.relayout(FOLLOW);
  });

// ---------- start: the shell opens the first file, then waits for the fonts before the window shows ----------
let fontsMs = 0;
// the first words on screen need their fonts, so the window waits for them instead of showing a flash of something else
app.beforeShow = async () => {
  const t = performance.now();
  await Promise.all([
    document.fonts.load('400 14px "Stack Sans Text"'),
    document.fonts.load('400 14px "HarmonyOS Sans SC"', '中'),
  ]);
  fontsMs = performance.now() - t;
};
app.startup = () => ({
  fonts_ms: fontsMs,
  visibility: document.visibilityState,
  file: cur.name || null,
  kind: cur.kind || null,
  editable: cur.kind
    ? !!(
        document.activeElement
        && (document.activeElement.isContentEditable || document.activeElement.classList.contains('ls'))
      )
    : false,
});
shell.begin();
