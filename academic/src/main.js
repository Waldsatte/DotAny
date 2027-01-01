// DotAny Academic: a LaTeX or Typst paper beside its typeset pages. The window around the work (the top line, the file
// menu, save as, settings, the close prompt, the empty window and the drop sheet) is the family's (shared/web,
// createShell); everything inside it is here. The pages come from the program's TeX and Typst engine (src-tauri,
// engine/), reached through backend.js; LaTeX.js (typeset.js) stands in where the engine isn't there.
import { createShell } from '@dotany/web/shell.js';
import { el, icon, root, reduce, sideways, sound, store } from '@dotany/web/shared.js';
import { toggleRow } from '@dotany/web/parts.js';
import { T, num } from '@dotany/web/i18n.js';
import { inkfall } from '@dotany/web/inkfall-input.js';
import { underGlass } from '@dotany/web/under-glass.js';
import { FOLLOW, REST, FRESH, glideStep, farJump } from '@dotany/web/core.js';
import { LUCIDE } from './icons.js';
import { OWN_ICONS } from './own-icons.js';
import * as be from './backend.js';
import { EditorState, StateField, StateEffect, Compartment } from '@codemirror/state';
import {
  EditorView,
  ViewPlugin,
  Decoration,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  drawSelection,
  showTooltip,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import {
  syntaxHighlighting,
  HighlightStyle,
  StreamLanguage,
  bracketMatching,
  indentOnInput,
} from '@codemirror/language';
import {
  autocompletion,
  completionKeymap,
  closeBrackets,
  closeBracketsKeymap,
  snippetCompletion,
  startCompletion,
  snippet,
} from '@codemirror/autocomplete';
import {
  search,
  SearchQuery,
  setSearchQuery,
  getSearchQuery,
  findNext,
  findPrevious,
  replaceNext,
  replaceAll,
  openSearchPanel,
  closeSearchPanel,
  searchPanelOpen,
} from '@codemirror/search';
import { stex } from '@codemirror/legacy-modes/mode/stex';
import { tags as t } from '@lezer/highlight';
import { typeset, explain } from './typeset.js';
import { readSync, lineAt as sheetLine, placeOf, mathOn } from './synctex.js';
import { readBib, plain } from './bib.js';
import { COMMANDS, ownCommands } from './commands.js';
import { headingsOf } from './headings.js';
import { infoOf } from './job.js';
import { typstMode, includedBy, countTypstWords, typstFigure, typstTable, typstProblem } from './typst.js';
import { toBlocks, labelsOf, bibOf, tocOf } from './latex2word.js';
import { lookOf as pageLook } from './pdflook.js';
import { writeDocx, TEXT_WIDTH } from './docxwrite.js';
import { templateOf } from './wordtemplate.js';
import { toOMML } from './mathml2omml.js';
import {
  countWords,
  cellsOf,
  tableOf,
  tableRows,
  figureOf,
  inTabular,
  mathAt,
  worthShowing,
  doiOf,
  entryOf,
  zoteroKey,
} from './texhelp.js';
import {
  REF_STYLES,
  refStyleOf,
  setRefStyle,
  withBibliography,
  defaultStyle,
  templateDecides,
  withPackage,
  packageFor,
  chapterly,
  chapterName,
  pullIn,
  chapterText,
  renamed,
  dropped,
  headingOf,
  setHeading,
  headable,
} from './texedit.js';

// the tool's own words in other languages: src/lang/<code>.json, added to the family's (shared/web/lang) by createShell
import en from './lang/en.json';
// English is always here; every other language is loaded when chosen (shared/web/i18n.js LANGS lists them)
const WORDS = {
  en,
  'zh-Hant': () => import('./lang/zh-Hant.json'),
  ja: () => import('./lang/ja.json'),
  ko: () => import('./lang/ko.json'),
  'es-419': () => import('./lang/es-419.json'),
  'pt-BR': () => import('./lang/pt-BR.json'),
  fr: () => import('./lang/fr.json'),
  de: () => import('./lang/de.json'),
  it: () => import('./lang/it.json'),
  pl: () => import('./lang/pl.json'),
  ru: () => import('./lang/ru.json'),
  uk: () => import('./lang/uk.json'),
  tr: () => import('./lang/tr.json'),
  id: () => import('./lang/id.json'),
  vi: () => import('./lang/vi.json'),
};

// pdf.js, its worker and the data it reads when a PDF doesn't carry its own, beside the page (scripts/build.mjs). The
// addresses are taken here, in the page's own module, so they are the page's folder and not a chunk's.
const PDF_WORKER = new URL('./pdf.worker.js', import.meta.url).href;
const PDF_DATA = {
  cMapUrl: new URL('./cmaps/', import.meta.url).href,
  cMapPacked: true,
  standardFontDataUrl: new URL('./standard_fonts/', import.meta.url).href,
};
// LaTeX.js's own sheet for the pages it sets, read inside the pages' shadow root (its fonts are in styles.css)
const LATEX_PAGES_CSS = new URL('./latex/pages.css', import.meta.url).href;

// a .typ file is Typst; everything else the page opens is LaTeX's
const isTyp = (f) => /\.typ$/i.test(f || '');
const EASE = 'cubic-bezier(.2, .7, .2, 1)';

// the save card's formats: the project's own source, and two copies made from it
const NOTE = {
  tex: '保存为 LaTeX 源码。',
  typ: '保存为 Typst 源码。',
  docx: 'Word 文档（.docx）；保留原有章节结构与可编辑数学公式。',
  pdf: '固定版式文档（PDF）；适用于归档、提交及打印，不支持二次排版。',
};
const FORMATS = {
  tex: { ext: '.tex', label: 'LaTeX' },
  typ: { ext: '.typ', label: 'Typst' },
  docx: { ext: '.docx', label: 'Word', export: true },
  pdf: { ext: '.pdf', label: 'PDF', export: true },
  // a bibliography opened on its own is saved as one
  bib: { ext: '.bib', label: 'BibTeX' },
};
// New's panel: a LaTeX paper or a Typst one
const NEW_GROUPS = [
  {
    key: 'paper',
    label: '论文',
    items: [
      { id: 'tex', label: 'LaTeX', ext: '.tex', also: 'tex 论文 paper thesis' },
      { id: 'typ', label: 'Typst', ext: '.typ', also: '论文 paper thesis' },
    ],
  },
];

const shell = createShell({
  name: 'DotAny Academic',
  icons: { ...LUCIDE, ...OWN_ICONS },
  words: WORDS,
  notices: () => import('./notices.generated.js'),
  licences: [
    ['JetBrains Mono', '代码字体', 'SIL OFL 1.1', 'font'],
    ['Computer Modern Unicode', '排版预览', 'SIL OFL 1.1', 'font'],
    ['CodeMirror', '代码编辑内核', 'MIT', 'core'],
    ['LaTeX.js', '排版预览', 'MIT'],
    ['KaTeX', '数学公式', 'MIT'],
    ['PDF.js', 'PDF 渲染引擎', 'Apache-2.0'],
    ['Tectonic', 'LaTeX 排版引擎', 'MIT'],
    ['Typst', 'Typst 排版引擎', 'Apache-2.0'],
    ['biber', '参考文献处理', 'Artistic-2.0'],
    ['TeX Live', 'LaTeX 宏包', 'LPPL, GPL …'],
  ],
  dropTitle: '拖拽文件或文件夹至此',
  fileKind: 'LaTeX 与 Typst 文件',
  cantOpen: { nomain: '未找到可排版的主文件。' },
  formats: FORMATS,
  formatsFor: () =>
    project && isBib(project.main) ? ['bib'] : project && isTyp(project.main) ? ['typ', 'pdf'] : ['tex', 'docx', 'pdf'],
  formatOf: () => (project && isBib(project.main) ? 'bib' : project && isTyp(project.main) ? 'typ' : 'tex'),
  // a save names the paper by its main file, whichever chapter is in the editor
  saveAsName: () => project && project.main.replace(/^.*\//, ''),
  saveNote: (k) =>
    k === 'docx' && useTemplate && wordTemplate
      ? T('沿用「{name}」的字体、标题样式、页边距与页眉页脚。', { name: wordTemplate.name })
      : NOTE[k],
  saveRows: (box, fmt, again) => {
    if (fmt === 'docx') templateRow(box, again);
    // a PDF copy can open in DotAny PDF once saved, when that tool is installed beside this one
    if (fmt === 'pdf' && pdfTool)
      box.append(
        toggleRow({
          id: 'pdfOpen',
          label: '在 DotAny PDF 中打开',
          get: () => openAfter,
          toggle: () => {
            openAfter = !openAfter;
          },
        })
      );
  },
  noteAtFoot: true,
  save: (path, key) => saveTo(path, key),
  // the dotany command's questions (src/job.js): the paper's headings as the outline lists them, and its references
  job: {
    info: () => infoOf(project.main, headingsOf(assembleDoc(), isTyp(project.main)), bibEntries),
  },
  saveInPlace: { save: () => saveHere(), auto: () => false },
  newFile: {
    label: '新建文件',
    menuLabel: '新建…',
    groups: NEW_GROUPS,
    create: (f) => shell.guard(() => newPaper(f.id)),
  },
  // the program decides on opening: a folder is opened too, as the paper it holds
  canOpen: () => 'ok',
  anyName: true,
  open: (path) => openPaper(path),
  show: (r) => hold(r.paper),
  clear: () => letGo(),
  // a project's files name each other (\input, the bibliography): a file is renamed in the outline (renameRow), which
  // rewrites the lines that name it, not from the file menu
  // a paper of one file is renamed from the file menu, like any other tool's file; a paper of several files from its
  // outline, where the lines that name the file change with it
  canRename: () => !!project && project.files.length === 1 && onDisk.has(project.main) && !renames.length,
  rename: async (name) => {
    const path = await be.renameMain(name);
    mainRenamed(name);
    return path;
  },
  dirty: () => dirty(),
  discard: () => forgetChanges(),
  beforeGuard: () => {
    shell.closePop();
    closeAsk();
  },
  drop: (paths) => filesDropped(paths),
  keys: (e) => keys(e),
  focus: () => {
    if (opened) view.focus();
  },
  editors: '.cm-editor',
  textMenus: '.cm-content',
});
const { app, chrome, head } = shell;
const say = (text) => shell.say(text);

// ---------- what's open: a project, the file it is typeset from, and the file being written ----------
// project.files lists every file by its path in the project; each keeps its own editor state while another is shown
let opened = false,
  project = null,
  fileName = '',
  wrapOn = true,
  viewOn = true,
  treeOn = false;
const states = new Map(),
  savedText = new Map();
const isBib = (f) => /\.bib$/i.test(f);
const isPicture = (f) => /\.(png|jpe?g|pdf|eps)$/i.test(f);
const textOf = (f) => (f === fileName ? view.state.doc.toString() : states.get(f).doc.toString());
// the project's pictures and fonts, by their path in the project: the bytes of one added here, null for one on disk
// (the program reads it there when it is needed). Pictures added since the last save are written with the next one.
const assets = new Map(),
  unsavedAssets = new Set();
// what the next save in place does besides writing the changed files: files renamed and deleted since the last one
let renames = [],
  removed = [];
// the text files that are on disk, by their names there
const onDisk = new Set();
const dirty = () =>
  opened
  && (project.files.some((f) => textOf(f) !== savedText.get(f))
    || unsavedAssets.size > 0
    || renames.length > 0
    || removed.length > 0);
// Save sits beside the state while there is something to save, as in Text with auto-save off
const noteDirty = () => {
  shell.changed();
  shell.saveReady(dirty());
};

// ---------- the window ----------
// the tool's buttons: find beside Settings and Save As, then after the separator the view's switches (the page view,
// wrapping, the outline)
const pageBtn = shell.headButton('pageToggle', 'pages', '页面视图', '页面视图 · {Mod+Enter}');
const findBtn = shell.headButton('findBtn', 'search', '查找', '查找 · {Mod+F}');
const wrapBtn = shell.headButton('wrapBtn', 'wrap', '自动换行', '自动换行 · {Alt+Z}');
const treeBtn = shell.headButton('treeBtn', 'tree', '大纲结构', '大纲结构');
pageBtn.previousElementSibling.before(findBtn);
[pageBtn, findBtn, wrapBtn, treeBtn].forEach((b) => {
  b.setAttribute('aria-pressed', 'false');
});
// Text's format bar under the top line: built further down, once what it does is
const bar = el('div', 'bar');
sideways(bar);
bar.setAttribute('role', 'toolbar');
bar.setAttribute('aria-label', '格式工具栏');
head.after(bar);
// the source on the left in Text's code view, the pages beside it, the outline at the right edge, the status line below
const host = el('div', 'codehost'),
  pane = el('aside', 'tx-view'),
  paper = el('div', 'tx-scroll');
pane.appendChild(paper);
const tree = el('aside', 'ctree');
tree.setAttribute('aria-label', '大纲结构');
const treeHead = el('div', 'ct-head', '大纲结构'),
  treeList = el('div', 'ct-list dyn');
tree.append(treeHead, treeList);
const shadow = paper.attachShadow({ mode: 'open' });
const status = el('footer', 'cstatus'),
  csL = el('div', 'cs-l'),
  csR = el('div', 'cs-r');
const valid = el('button', 'cs-valid dyn');
valid.type = 'button';
valid.id = 'texState';
const validText = el('span'),
  countEl = el('span'),
  moreEl = el('span');
validText.append(countEl, moreEl);
valid.appendChild(validText);
const posEl = el('span', 'cs-b dyn'),
  langEl = el('span', 'cs-lang', 'LaTeX'),
  encEl = el('span', 'cs-b', 'UTF-8');
// the files not saved in UTF-8 (an older Chinese file in GBK reads as GB18030), by name; a save keeps each one's
const encodings = new Map();
const showEnc = (f) => (encEl.textContent = encodings.get(f) || 'UTF-8');
function moveEnc(from, to) {
  if (!encodings.has(from)) return;
  encodings.set(to, encodings.get(from));
  encodings.delete(from);
}
csL.append(valid);
csR.append(posEl, encEl, langEl);
status.append(csL, csR);
shell.stage.replaceWith(host, pane, tree, status);
shell.translates(bar, tree);
// the tool's menus are the family's (shell.openPop); one opened from the bar hangs centred under its button
const toolMenu = () => document.getElementById('toolMenu');
const menuOpen = () => shell.menuOpen;
const closePop = () => shell.closePop();
// a menu at the pointer: a file's row in the outline, a formula on the page
function menuAt(e, items, pick) {
  const at = {
    getBoundingClientRect: () => ({
      left: e.clientX,
      top: e.clientY,
      right: e.clientX,
      bottom: e.clientY,
      width: 0,
      height: 0,
    }),
    contains: () => false,
  };
  shell.openPop(at, items, pick, { at: [e.clientX, e.clientY] });
}

// ---------- one colour of ink: DotAny Text's, with LaTeX's commands in the weight of keywords ----------
const inkStyle = HighlightStyle.define([
  { tag: [t.propertyName], color: 'var(--text)', fontWeight: '500' },
  {
    tag: [t.keyword, t.controlKeyword, t.operatorKeyword, t.definitionKeyword, t.moduleKeyword],
    color: 'var(--text)',
    fontWeight: '500',
  },
  {
    tag: [t.function(t.definition(t.variableName)), t.definition(t.className)],
    color: 'var(--text)',
    fontWeight: '500',
  },
  { tag: [t.string, t.special(t.string)], color: 'var(--code-soft)' },
  { tag: [t.number, t.bool, t.null], color: 'var(--text)', fontStyle: 'italic' },
  { tag: [t.comment, t.lineComment, t.blockComment], color: 'var(--code-faint)', fontStyle: 'italic' },
  {
    tag: [t.punctuation, t.separator, t.bracket, t.brace, t.squareBracket, t.paren, t.operator],
    color: 'var(--code-faint)',
  },
]);
const texInk = HighlightStyle.define([
  { tag: [t.tagName], color: 'var(--text)', fontWeight: '500' },
  { tag: [t.atom], color: 'var(--text)' },
  { tag: [t.special(t.variableName), t.keyword], color: 'var(--code-soft)' },
  { tag: [t.invalid], color: 'var(--c-red)' },
]);

// ---------- 落墨 Inkfall: DotAny Text's caret and letters, as they are ----------
const caretPlugin = ViewPlugin.fromClass(
  class {
    constructor(view) {
      this.view = view;
      this.dom = document.createElement('div');
      this.dom.className = 'cm-dcaret is-off';
      this.dom.setAttribute('aria-hidden', 'true');
      view.scrollDOM.appendChild(this.dom);
      this.cur = null;
      this.until = 0;
      this.raf = 0;
      this.last = 0;
      this.movedAt = 0;
      this.frame = this.frame.bind(this);
      this.kick();
    }
    update(u) {
      if (
        u.selectionSet
        || u.docChanged
        || u.geometryChanged
        || u.focusChanged
        || u.viewportChanged
        || u.transactions.some((tr) => tr.effects.some((e) => e.is(nudgeCaret)))
      )
        this.kick();
    }
    kick() {
      this.until = performance.now() + FOLLOW;
      if (!this.raf) {
        this.last = performance.now();
        this.raf = requestAnimationFrame(this.frame);
      }
    }
    target() {
      const v = this.view,
        r = v.state.selection.main;
      if (!r.empty || !v.hasFocus) return null;
      root.classList.add('measuring');
      const c = v.coordsAtPos(r.head, r.assoc || 1) || v.coordsAtPos(r.head, -1);
      root.classList.remove('measuring');
      if (!c) return null;
      const box = v.scrollDOM.getBoundingClientRect();
      return {
        x: c.left - box.left + v.scrollDOM.scrollLeft,
        y: c.top - box.top + v.scrollDOM.scrollTop,
        h: c.bottom - c.top,
      };
    }
    frame(now) {
      this.raf = 0;
      const dt = Math.min(64, now - this.last);
      this.last = now;
      const tg = this.target();
      if (!tg) {
        this.dom.classList.add('is-off');
        if (now < this.until) this.raf = requestAnimationFrame(this.frame);
        return;
      }
      let c = this.cur,
        moving = false;
      if (reduce || farJump(c, tg, tg.h) || this.dom.classList.contains('is-off')) c = { ...tg };
      else ({ pos: c, moving } = glideStep(c, tg, dt));
      if (!this.cur || moving || c.x !== this.cur.x || c.y !== this.cur.y) this.movedAt = now;
      this.cur = c;
      this.dom.classList.remove('is-off');
      this.dom.style.transform = `translate(${c.x}px, ${c.y}px)`;
      this.dom.style.height = c.h + 'px';
      this.dom.classList.toggle('is-blink', now - this.movedAt > REST);
      if (moving || now < this.until) this.raf = requestAnimationFrame(this.frame);
      else if (!this.dom.classList.contains('is-blink'))
        setTimeout(() => this.kick(), REST - (now - this.movedAt) + 20);
    }
    destroy() {
      cancelAnimationFrame(this.raf);
      this.dom.remove();
    }
  }
);
const dropFresh = StateEffect.define();
const nudgeCaret = StateEffect.define();
const freshField = StateField.define({
  create: () => [],
  update(list, tr) {
    let out = list;
    if (tr.docChanged && out.length)
      out = out
        .map((f) => ({ from: tr.changes.mapPos(f.from, 1), to: tr.changes.mapPos(f.to, -1), t: f.t }))
        .filter((f) => f.to > f.from);
    if (!reduce && tr.isUserEvent('input.type') && !tr.isUserEvent('input.type.compose')) {
      const now = performance.now();
      tr.changes.iterChanges((fa, ta, fb, tb, ins) => {
        if (tb > fb && !ins.toString().includes('\n')) out = [...out, { from: fb, to: tb, t: now }];
      });
    }
    for (const e of tr.effects) if (e.is(dropFresh)) out = out.filter((f) => e.value - f.t < FRESH);
    return out;
  },
});
const freshPlugin = ViewPlugin.fromClass(
  class {
    constructor(view) {
      this.view = view;
      this.decorations = Decoration.none;
      this.timer = 0;
    }
    update(u) {
      const list = u.state.field(freshField);
      if (!list.length || u.view.composing) {
        this.decorations = Decoration.none;
        return;
      }
      const now = performance.now();
      this.decorations = Decoration.set(
        list.map((f) =>
          Decoration.mark({
            class: 'inkfall-fresh',
            attributes: { style: `animation-delay:-${Math.round(now - f.t)}ms` },
          }).range(f.from, f.to)
        ),
        true
      );
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.view.dispatch({ effects: dropFresh.of(performance.now()) }), FRESH + 20);
    }
    destroy() {
      clearTimeout(this.timer);
    }
  },
  { decorations: (p) => p.decorations }
);

// ---------- what can be written next: references, labels and environments from the document itself ----------
let bibEntries = [];
const textFiles = () => (project ? project.files.filter((f) => !isBib(f)) : []);
const ENVS = [
  'equation',
  'equation*',
  'align',
  'align*',
  'itemize',
  'enumerate',
  'figure',
  'table',
  'abstract',
  'gather',
];
// a citation being written: LaTeX's \cite, natbib's \citep and \citet, biblatex's \parencite, \textcite, \autocite and
// the rest, each with up to two [notes] before its keys
const CITE =
  /\\(?:[cC]ite[pt]?|[pP]arencite|[tT]extcite|[aA]utocite|[sS]martcite|[fF]ootcite|supercite|citeauthor|citeyear|nocite)\*?(?:\[[^\]]*\]){0,2}\{[^}]*$/;
// the last row of a citation's list says what else it takes: a DOI, pasted in, is looked up and its work added to the
// .bib. It is only a sentence: choosing it inserts nothing, and it goes as soon as a key is being typed (no label to match)
const doiHint = () =>
  lookUpDoi ? [{ label: '', displayLabel: T('粘贴 DOI 以查询文献'), type: 'text', boost: -99, apply: () => {} }] : [];
const doiChoice = (typed, doi) => ({
  label: typed,
  displayLabel: T('查询文献'),
  detail: doi,
  type: 'text',
  apply: (v, c, f, to) => fetchWork(doi, f, to),
});
function texComplete(ctx) {
  if (isTyp(fileName)) {
    // a DOI written after @ is looked up, as in LaTeX's \cite
    const d = ctx.matchBefore(/(^|[^\w@])@\S+$/),
      dTyped = d && d.text.slice(d.text.indexOf('@') + 1),
      dDoi = dTyped && doiOf(dTyped);
    if (dDoi && lookUpDoi) return { from: d.to - dTyped.length, options: [doiChoice(dTyped, dDoi)], filter: false };
    // Typst cites and refers with the same @: works from the .bib, and every <label> in the project
    const at = ctx.matchBefore(/(^|[^\w@])@[\w:.-]*$/);
    if (!at) return null;
    const labels = [];
    for (const f of textFiles())
      textOf(f)
        .split('\n')
        .forEach((l, i) => {
          for (const m of l.matchAll(/<([\w:.-]+)>/g))
            labels.push({ label: m[1], detail: f.split('/').pop() + ' ' + (i + 1), type: 'text' });
        });
    const works = bibEntries.map((e) => ({
      label: e.key,
      detail: plain(e.fields.title || '').slice(0, 48),
      type: 'text',
    }));
    return {
      from: at.from + at.text.indexOf('@') + 1,
      options: [...labels, ...works, ...doiHint()],
      validFor: /^[\w:.-]*$/,
    };
  }
  const cite = ctx.matchBefore(CITE);
  if (cite) {
    const from = cite.from + Math.max(cite.text.indexOf('{'), cite.text.lastIndexOf(',')) + 1;
    const typed = ctx.state.sliceDoc(from, ctx.pos).trim(),
      doi = doiOf(typed);
    // a DOI written where a key goes: one choice, which looks the work up; nothing is asked of the network before
    if (doi && lookUpDoi) return { from, options: [doiChoice(typed, doi)], filter: false };
    return {
      from,
      options: [
        ...bibEntries.map((e) => ({ label: e.key, detail: plain(e.fields.title || '').slice(0, 48), type: 'text' })),
        ...doiHint(),
      ],
      validFor: /^[\w:-]*$/,
    };
  }
  const ref = ctx.matchBefore(/\\(?:eq|c|C|auto|page)?ref\{[\w:.-]*$/);
  if (ref) {
    // every label in the project, by the file and line it is set in
    const labels = [];
    for (const f of textFiles())
      textOf(f)
        .split('\n')
        .forEach((l, i) => {
          for (const m of l.matchAll(/\\label\{([^}]*)\}/g))
            labels.push({ label: m[1], detail: f.split('/').pop() + ' ' + (i + 1), type: 'text' });
        });
    return { from: ref.from + ref.text.indexOf('{') + 1, options: labels, validFor: /^[\w:.-]*$/ };
  }
  const env = ctx.matchBefore(/\\begin\{[\w*]*$/);
  if (env)
    return {
      from: env.from + 7,
      options: ENVS.map((e) => ({
        label: e,
        type: 'text',
        apply: (v, c, f, to) => {
          v.dispatch({
            changes: { from: f, to, insert: `${e}}\n  \n\\end{${e}` },
            selection: { anchor: f + e.length + 4 },
          });
          need(e, true);
        },
      })),
    };
  // a command: Tab moves through the boxes it leaves to fill; the project's own commands come with it
  const cmd = ctx.matchBefore(/\\[A-Za-z]*\*?$/);
  if (cmd && (cmd.text.length > 1 || ctx.explicit)) {
    const own = ownCommands(textFiles().map(textOf)),
      names = new Set(own.map((c) => c[0]));
    const all = [...own, ...COMMANDS.filter((c) => !names.has(c[0]))];
    // after the last box, Tab goes on past the command's closing brace
    return {
      from: cmd.from,
      options: all.map(([label, body, sign]) =>
        withNeed(
          snippetCompletion(body.includes('${') ? body + '${0}' : body, { label, detail: sign, type: 'text' }),
          label
        )
      ),
      validFor: /^\\[A-Za-z]*\*?$/,
    };
  }
  return null;
}
// ---------- the writer's Zotero library, searched while a citation is written ----------
// The Zotero program on this computer answers (the window can't reach it itself). Its works are offered beside the
// .bib's own, the ones the .bib already has left out; picking one adds it to the .bib, as a work found by its DOI is.
// Without Zotero there is nothing; with Zotero there but not readable, the list's last row says what is missing.
const zotero = { status: 'none', asked: -1e9, found: new Map() };
async function zoteroNow() {
  if (performance.now() - zotero.asked > 5000) {
    zotero.asked = performance.now();
    zotero.status = await be.zoteroStatus().catch(() => 'none');
  }
  return zotero.status;
}
const ZOTERO_HINT = {
  ready: () => T('按作者、标题或年份搜索 Zotero'),
  off: () => T('请在 Zotero 中开启本地连接权限（设置 › 高级）'),
  closed: () => T('启动 Zotero 后即可在此搜索文献库'),
  old: () => T('需要 Zotero 7 及以上版本'),
};
// a title as two writings of it compare: letters and digits only, in lower case
const sameTitle = (t) =>
  plain(t || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
// the .bib entry a work from Zotero already is: the same DOI, the key its writer gave it, or the same title
function inBib(w) {
  const doi = w.doi.toLowerCase(),
    title = sameTitle(w.title);
  return bibEntries.find(
    (e) =>
      (doi && String(e.fields.doi || '').toLowerCase() === doi)
      || (w.cite_key && e.key === w.cite_key)
      || (title && sameTitle(e.fields.title) === title)
  );
}
async function zoteroComplete(ctx) {
  let from, typed;
  if (isTyp(fileName)) {
    const at = ctx.matchBefore(/(^|[^\w@])@[\w:.-]*$/);
    if (!at) return null;
    from = at.from + at.text.indexOf('@') + 1;
  } else {
    const cite = ctx.matchBefore(CITE);
    if (!cite) return null;
    from = cite.from + Math.max(cite.text.indexOf('{'), cite.text.lastIndexOf(',')) + 1;
  }
  typed = ctx.state.sliceDoc(from, ctx.pos).trim();
  if (doiOf(typed)) return null;
  const status = await zoteroNow();
  if (ctx.aborted || !ZOTERO_HINT[status]) return null;
  // what the list says before anything is typed; once a key is being typed it goes, as the DOI's sentence does
  if (!typed)
    return {
      from,
      options: [{ label: '', displayLabel: ZOTERO_HINT[status](), type: 'text', boost: -99, apply: () => {} }],
    };
  if (status !== 'ready' || typed.length < 2) return null;
  // a pause in the typing before Zotero is asked; what it answered once is kept for the same words
  let found = zotero.found.get(typed);
  if (!found) {
    await new Promise((r) => setTimeout(r, 120));
    if (ctx.aborted) return null;
    found = await be.zoteroSearch(typed).catch(() => []);
    if (zotero.found.size > 60) zotero.found.clear();
    zotero.found.set(typed, found);
  }
  if (ctx.aborted) return null;
  const taken = new Set(bibEntries.map((e) => e.key));
  const options = found
    .filter((w) => !inBib(w))
    .map((w) => {
      const key = zoteroKey(w, taken);
      taken.add(key);
      return {
        label: typed,
        displayLabel: key,
        detail: 'Zotero · ' + plain(w.title).slice(0, 40),
        type: 'text',
        boost: -1,
        apply: (v, c, f, to) => fromZotero(w, key, f, to),
      };
    });
  return options.length ? { from, options, filter: false } : null;
}

// ---------- the editor: DotAny Text's code view, reading LaTeX ----------
const wrapPart = new Compartment();
// the formula the caret is in, set beside it (tipFor, further down). One box is kept while the caret goes from formula
// to formula, so it moves and changes size instead of being drawn again.
let tipCache = null,
  tipGood = null,
  tipAt = null,
  tipSwapped = 0,
  glideT = 0;
const tipBox = el('div', 'math-tip'),
  tipIn = el('div');
tipBox.appendChild(tipIn);
const tipView = { dom: tipBox, mount: (v) => fillTip(v.state), update: (u) => fillTip(u.state) };
const tipCreate = () => {
  tipAt = null;
  tipBox.classList.remove('glide');
  return tipView;
};
// text the editor writes itself (a pasted table, a figure, a key found for a DOI) settles in like typed text
const settle = StateEffect.define(),
  settled = StateEffect.define();
const madeField = StateField.define({
  create: () => Decoration.none,
  update(set, tr) {
    if (tr.effects.some((e) => e.is(settled))) return Decoration.none;
    set = set.map(tr.changes);
    if (!reduce && tr.effects.some((e) => e.is(settle))) {
      const add = [];
      tr.changes.iterChanges((fa, ta, fb, tb) => {
        if (tb > fb) add.push(Decoration.mark({ class: 'inkfall-fresh' }).range(fb, tb));
      });
      set = set.update({ add, sort: true });
    }
    return set;
  },
  provide: (f) => EditorView.decorations.from(f),
});
const madePlugin = ViewPlugin.fromClass(
  class {
    update(u) {
      if (u.transactions.some((t) => t.effects.some((e) => e.is(settle)))) {
        clearTimeout(this.t);
        this.t = setTimeout(() => u.view.dispatch({ effects: settled.of(null) }), FRESH + 40);
      }
    }
    destroy() {
      clearTimeout(this.t);
    }
  }
);
const mathTip = StateField.define({
  create: () => null,
  update: (v, tr) => (tr.docChanged || tr.selection ? tipFor(tr.state) : v),
  provide: (f) => showTooltip.from(f),
});
const view = new EditorView({
  parent: host,
  state: EditorState.create({ doc: '', extensions: editorExtensions('') }),
});
// the status line covers the bottom 30px
underGlass(view.scrollDOM, chrome, 38);
// CodeMirror takes a closed tooltip away at once; a copy stays where it was for the fade
new MutationObserver((list) => {
  if (reduce) return;
  for (const m of list)
    for (const n of m.removedNodes) {
      if (
        !(n instanceof HTMLElement)
        || !n.matches('.cm-tooltip-autocomplete, .math-tip')
        || n.classList.contains('gone')
        || n.style.top === '-10000px'
      )
        continue;
      const g = n.cloneNode(true);
      g.removeAttribute('id');
      g.setAttribute('aria-hidden', 'true');
      g.classList.add('gone');
      view.dom.appendChild(g);
      setTimeout(() => g.remove(), 260);
    }
}).observe(view.dom, { childList: true });
function editorExtensions(name) {
  return [
    lineNumbers(),
    highlightActiveLine(),
    highlightActiveLineGutter(),
    history(),
    drawSelection({ cursorBlinkRate: 0 }),
    indentOnInput(),
    bracketMatching(),
    closeBrackets(),
    StreamLanguage.define(isTyp(name) ? typstMode : stex),
    syntaxHighlighting(inkStyle),
    syntaxHighlighting(texInk),
    autocompletion({ override: [texComplete, zoteroComplete], icons: false }),
    search({
      top: true,
      createPanel: () => {
        const dom = el('div');
        dom.style.display = 'none';
        return { dom, update: () => syncCount() };
      },
    }),
    mathTip,
    madeField,
    madePlugin,
    EditorView.domEventHandlers({ paste: onPaste }),
    wrapPart.of(wrapOn ? EditorView.lineWrapping : []),
    caretPlugin,
    freshField,
    freshPlugin,
    EditorView.scrollMargins.of(() => ({ top: 72, bottom: 56, left: 56, right: 24 })),
    EditorView.contentAttributes.of({ spellcheck: 'false', autocapitalize: 'off', autocorrect: 'off' }),
    keymap.of([
      {
        key: 'Alt-z',
        run: () => {
          sound();
          toggleWrap();
          return true;
        },
        preventDefault: true,
      },
      {
        key: 'Mod-Enter',
        run: () => {
          if (!pageBtn.hidden) {
            sound();
            toggleView();
          }
          return true;
        },
        preventDefault: true,
      },
      { key: 'Mod-f', run: openFind, preventDefault: true },
      { key: 'Mod-/', run: toggleComment, preventDefault: true },
      { key: 'Mod-b', run: (v) => wrapWith(v, 'bf'), preventDefault: true },
      { key: 'Mod-i', run: (v) => wrapWith(v, 'it'), preventDefault: true },
      { key: 'Alt-=', run: () => putFormula(false), preventDefault: true },
      { key: 'Alt-Shift-=', run: () => putFormula(true), preventDefault: true },
      ...closeBracketsKeymap,
      ...completionKeymap,
      ...historyKeymap,
      indentWithTab,
      ...defaultKeymap,
    ]),
    EditorView.updateListener.of((u) => {
      if (u.docChanged && opened) {
        if (isBib(fileName)) bibEntries = readBib(u.state.doc.toString());
        noteDirty();
        soon();
        treeSoon();
      }
      if (u.docChanged || u.selectionSet) {
        syncPos();
        markTree();
        syncBar();
        if (u.selectionSet && !u.docChanged) followCaret();
      }
    }),
  ];
}
function toggleWrap() {
  wrapOn = !wrapOn;
  view.dispatch({ effects: wrapPart.reconfigure(wrapOn ? EditorView.lineWrapping : []) });
  wrapBtn.setAttribute('aria-pressed', String(wrapOn));
}
wrapBtn.addEventListener('click', () => {
  sound();
  toggleWrap();
  view.focus();
});
function syncPos() {
  const s = view.state,
    h = s.selection.main.head,
    l = s.doc.lineAt(h);
  posEl.textContent = T('第 {line} 行，第 {col} 列', { line: l.number, col: h - l.from + 1 });
  if (warns.length && !problem) drawValid();
}

// ---------- find and replace: DotAny Text's, as it is ----------
const ic = icon,
  parent = app,
  before = chrome,
  ctx = { buttons: { find: findBtn } },
  fieldInk = inkfall;
const find = el('div', 'cfind');
find.setAttribute('role', 'search');
find.setAttribute('aria-label', '查找');
const mkInput = (id, ph) => {
  const wrap = el('span', 'fi'),
    i = document.createElement('input');
  i.type = 'text';
  i.id = id;
  i.placeholder = ph;
  i.spellcheck = false;
  i.autocomplete = 'off';
  wrap.appendChild(i);
  return { wrap, i };
};
const fFind = mkInput('findText', '查找'),
  fRep = mkInput('replaceText', '替换为');
const count = el('span', 'f-count dyn');
const fBtn = (name, label, run, toggle) => {
  const b = el('button', 'f-b');
  b.type = 'button';
  b.innerHTML = ic(name);
  b.setAttribute('aria-label', label);
  b.dataset.tip = label;
  b.addEventListener('mousedown', (e) => e.preventDefault());
  b.addEventListener('click', () => {
    sound();
    run(b);
  });
  if (toggle) b.setAttribute('aria-pressed', 'false');
  return b;
};
const toggleOpt = (b) => {
  b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true'));
  applyQuery();
};
const bCase = fBtn('caseOn', '区分大小写', toggleOpt, true),
  bWord = fBtn('word', '全字匹配', toggleOpt, true),
  bRe = fBtn('regex', '正则表达式', toggleOpt, true);
const bPrev = fBtn('up', '上一个', () => findPrevious(view)),
  bNext = fBtn('down', '下一个', () => findNext(view));
const bClose = fBtn('close', '关闭', () => closeFind());
const bMore = fBtn(
  'right',
  '替换',
  () => {
    find.classList.toggle('rep');
    bMore.setAttribute('aria-pressed', String(find.classList.contains('rep')));
    if (find.classList.contains('rep')) fRep.i.focus();
  },
  true
);
bMore.classList.add('f-more');
const row1 = el('div', 'f-row'),
  row2 = el('div', 'f-row f-rep');
const repOne = el('button', 'btn soft f-t', '替换'),
  repAll = el('button', 'btn soft f-t', '全部替换');
repOne.type = 'button';
repAll.type = 'button';
repOne.id = 'replaceOne';
repAll.id = 'replaceAll';
[repOne, repAll].forEach((b) => b.addEventListener('mousedown', (e) => e.preventDefault()));
repOne.addEventListener('click', () => {
  sound();
  applyQuery();
  replaceNext(view);
});
repAll.addEventListener('click', () => {
  sound();
  applyQuery();
  replaceAll(view);
});
row1.append(bMore, fFind.wrap, count, bCase, bWord, bRe, bPrev, bNext, bClose);
const repBox = el('div', 'f-repbox');
row2.append(fRep.wrap, repOne, repAll);
repBox.appendChild(row2);
find.append(row1, repBox);
parent.insertBefore(find, before);
fieldInk(fFind.i);
fieldInk(fRep.i);
const on = (b) => b.getAttribute('aria-pressed') === 'true';
function applyQuery() {
  if (!view) return;
  view.dispatch({
    effects: setSearchQuery.of(
      new SearchQuery({
        search: fFind.i.value,
        caseSensitive: on(bCase),
        wholeWord: on(bWord),
        regexp: on(bRe),
        replace: fRep.i.value,
      })
    ),
  });
  syncCount();
}
function syncCount() {
  if (!view || !find.classList.contains('on')) return;
  const q = getSearchQuery(view.state);
  if (!q.search) {
    count.textContent = '';
    find.classList.remove('none');
    return;
  }
  if (!q.valid) {
    count.textContent = T('语法无效');
    find.classList.add('none');
    return;
  }
  const sel = view.state.selection.main;
  let n = 0,
    cur = 0;
  const c = q.getCursor(view.state);
  while (n < 5000) {
    const r = c.next();
    if (r.done) break;
    n++;
    if (r.value.from === sel.from && r.value.to === sel.to) cur = n;
  }
  count.textContent = n ? `${cur || '–'}/${n}` : T('无匹配结果');
  find.classList.toggle('none', !n);
}
function openFind() {
  sound();
  const s = view.state,
    sel = s.selection.main;
  if (!sel.empty && !s.sliceDoc(sel.from, sel.to).includes('\n')) fFind.i.value = s.sliceDoc(sel.from, sel.to);
  if (!searchPanelOpen(s)) openSearchPanel(view);
  find.classList.add('on');
  ctx.buttons.find.setAttribute('aria-pressed', 'true');
  applyQuery();
  fFind.i.focus();
  fFind.i.select();
  return true;
}
function closeFind() {
  find.classList.remove('on');
  ctx.buttons.find.setAttribute('aria-pressed', 'false');
  if (view) {
    closeSearchPanel(view);
    view.focus();
  }
}
[fFind.i, fRep.i].forEach((i) => {
  i.addEventListener('input', applyQuery);
  i.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      sound();
      closeFind();
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (i === fRep.i) {
        applyQuery();
        replaceNext(view);
      } else if (e.shiftKey) findPrevious(view);
      else findNext(view);
      syncCount();
    }
  });
});
findBtn.addEventListener('click', () => {
  if (find.classList.contains('on')) {
    sound();
    closeFind();
  } else openFind();
});
shell.translates(find);

// ---------- small keys: lines made comments, words made bold or italic ----------
function toggleComment(v) {
  const s = v.state,
    nums = new Set();
  for (const r of s.selection.ranges)
    for (let n = s.doc.lineAt(r.from).number; n <= s.doc.lineAt(r.to).number; n++) nums.add(n);
  const ls = [...nums].map((n) => s.doc.line(n)).filter((l) => l.text.trim());
  if (!ls.length) return true;
  // every line a comment already: the marks come off; otherwise each line gets one
  const mark = isTyp(fileName) ? '//' : '%',
    marked = new RegExp('^(\\s*)(' + mark + ' ?)?');
  const all = ls.every((l) => l.text.trimStart().startsWith(mark));
  v.dispatch({
    changes: ls.map((l) => {
      const m = marked.exec(l.text);
      return all
        ? { from: l.from + m[1].length, to: l.from + m[0].length }
        : { from: l.from + m[1].length, insert: mark + ' ' };
    }),
  });
  return true;
}
// \textbf and \textit in the words, \mathbf and \mathit in a formula; pressed again, the command comes off
function wrapWith(v, how) {
  if (isTyp(fileName)) return wrapTyp(v, how === 'bf' ? '*' : '_');
  const s = v.state,
    r = s.selection.main,
    cmd = '\\' + (mathAt(s.doc.toString(), r.from) ? 'math' : 'text') + how,
    text = s.sliceDoc(r.from, r.to);
  if (s.sliceDoc(r.from - cmd.length - 1, r.from) === cmd + '{' && s.sliceDoc(r.to, r.to + 1) === '}') {
    v.dispatch({
      changes: [
        { from: r.from - cmd.length - 1, to: r.from },
        { from: r.to, to: r.to + 1 },
      ],
      selection: { anchor: r.from - cmd.length - 1, head: r.to - cmd.length - 1 },
    });
    return true;
  }
  const a = r.from + cmd.length + 1;
  v.dispatch({
    changes: [
      { from: r.from, insert: cmd + '{' },
      { from: r.to, insert: '}' },
    ],
    selection: { anchor: a, head: a + text.length },
    effects: settle.of(null),
  });
  return true;
}

// Typst's *strong* and _emphasis_; pressed again, the marks come off
function wrapTyp(v, mark) {
  const s = v.state,
    r = s.selection.main,
    text = s.sliceDoc(r.from, r.to);
  if (s.sliceDoc(r.from - 1, r.from) === mark && s.sliceDoc(r.to, r.to + 1) === mark) {
    v.dispatch({
      changes: [
        { from: r.from - 1, to: r.from },
        { from: r.to, to: r.to + 1 },
      ],
      selection: { anchor: r.from - 1, head: r.to - 1 },
    });
    return true;
  }
  v.dispatch({
    changes: [
      { from: r.from, insert: mark },
      { from: r.to, insert: mark },
    ],
    selection: { anchor: r.from + 1, head: r.from + 1 + text.length },
    effects: settle.of(null),
  });
  return true;
}

// ---------- pictures and tables pasted in ----------
// a block of lines put on lines of its own at the caret, in the caret's indent; the caret goes after `caretAfter`
function insertBlock(text, caretAfter) {
  const s = view.state,
    line = s.doc.lineAt(s.selection.main.head),
    indent = /^\s*/.exec(line.text)[0];
  const body = text
      .split('\n')
      .map((l) => indent + l)
      .join('\n'),
    blank = !line.text.trim();
  const from = blank ? line.from : line.to,
    insert = blank ? body : '\n' + body;
  view.dispatch({
    changes: { from, to: line.to, insert },
    selection: { anchor: from + insert.indexOf(caretAfter) + caretAfter.length },
    scrollIntoView: true,
    effects: settle.of(null),
  });
}
// the change to a file that may not be the one in the editor
function editFile(f, change) {
  // several changes, each where it stands in the file as it is now
  if (Array.isArray(change))
    change = [...change].sort((a, b) => a.from - b.from).map(({ from, to, insert }) => ({ from, to, insert }));
  if (f === fileName) view.dispatch({ changes: change, effects: settle.of(null) });
  else {
    states.set(f, states.get(f).update({ changes: change }).state);
    noteDirty();
    soon();
    treeSoon();
  }
}
// a package the main file lacks, added to its preamble
function needPackage(pkg) {
  if (!project || isTyp(project.main)) return false;
  const add = withPackage(textOf(project.main), pkg);
  if (add) editFile(project.main, add);
  return !!add;
}
// a command or environment chosen from the list brings the package it needs into the main file
function withNeed(c, name) {
  const run = c.apply;
  c.apply = (v, comp, from, to) => {
    run(v, comp, from, to);
    need(name, false);
  };
  return c;
}
function need(name, env) {
  if (!project || isTyp(project.main)) return;
  const pkg = packageFor(textOf(project.main), name, env);
  if (pkg && needPackage(pkg)) say(T('已添加宏包 {pkg}。', { pkg }));
}
// a picture pasted has no name of its own worth keeping; one dropped keeps its own. Only PNG and JPEG are read by
// the engine, so anything else is drawn again as a PNG.
async function addPicture(file, own) {
  let bytes = new Uint8Array(await file.arrayBuffer()),
    ext = file.type === 'image/jpeg' ? 'jpg' : 'png';
  if (!/^image\/(png|jpeg)$/.test(file.type)) bytes = await asPng(file);
  const stem = own
    ? own
        .replace(/\.[^.]+$/, '')
        .replace(/[^\w.-]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'picture'
    : 'pasted';
  let name,
    n = 0;
  do ((name = `figures/${stem}${own && !n ? '' : '-' + (n + 1)}.${ext}`), n++);
  while (assets.has(name) || project.files.includes(name));
  assets.set(name, bytes);
  unsavedAssets.add(name);
  be.addAsset(name, bytes);
  if (isTyp(fileName)) insertBlock(typstFigure(name, name.slice(8).replace(/\.\w+$/, '')), 'caption: [');
  else {
    insertBlock(figureOf(name, name.slice(8).replace(/\.\w+$/, '')), '\\caption{');
    needPackage('graphicx');
  }
  noteDirty();
  drawTree();
  soon();
}
async function asPng(file) {
  const img = await createImageBitmap(file),
    c = el('canvas');
  c.width = img.width;
  c.height = img.height;
  c.getContext('2d').drawImage(img, 0, 0);
  return new Uint8Array(await (await new Promise((done) => c.toBlob(done, 'image/png'))).arrayBuffer());
}
function onPaste(e, v) {
  if (!opened || !e.clipboardData) return false;
  const dt = e.clipboardData,
    text = dt.getData('text/plain');
  // a spreadsheet's cells come before its picture: Excel puts both on the clipboard
  const cells = cellsOf(text);
  if (cells) {
    e.preventDefault();
    // inside a tabular only the rows go in; elsewhere a whole three-line table
    if (isTyp(fileName)) insertBlock(typstTable(cells), 'caption: [');
    else if (inTabular(v.state.sliceDoc(0, v.state.selection.main.from)))
      v.dispatch(v.state.replaceSelection(tableRows(cells)), { effects: settle.of(null) });
    else {
      insertBlock(tableOf(cells), '\\caption{');
      needPackage('booktabs');
    }
    return true;
  }
  const pic = [...dt.items].find((i) => i.kind === 'file' && /^image\//.test(i.type));
  if (pic) {
    e.preventDefault();
    addPicture(pic.getAsFile());
    return true;
  }
  // a DOI pasted into \cite{, or after Typst's @, offers to look it up
  const doi = doiOf(text),
    s = v.state,
    r = s.selection.main;
  const before = s.sliceDoc(s.doc.lineAt(r.from).from, r.from);
  if (doi && (isTyp(fileName) ? /(^|[^\w@])@$/.test(before) : CITE.test(before))) {
    e.preventDefault();
    v.dispatch(s.replaceSelection(doi));
    startCompletion(v);
    return true;
  }
  return false;
}

// ---------- the format bar: DotAny Text's, writing LaTeX or Typst ----------
// Headings on Text's track with its sliding pill, then the groups: words, lists, what is put in, what is cited. Each
// button writes the command a writer would have typed, where the caret is, and leaves the caret where the words go.
const seg = el('div', 'seg'),
  segPill = el('i', 'pl');
seg.appendChild(segPill);
function barBtn(cls, html, label, tip, run) {
  const b = el('button', cls);
  b.type = 'button';
  b.innerHTML = html;
  b.setAttribute('aria-label', label);
  if (tip) b.dataset.tip = tip;
  b.addEventListener('mousedown', (e) => e.preventDefault());
  b.addEventListener('click', () => {
    sound();
    run(b);
    if (!menuOpen()) view.focus();
  });
  return b;
}
const barGroup = (items) => {
  const g = el('div', 'grp');
  g.append(...items);
  return g;
};
// a menu opened from a button in the middle of the window: under it and centred on it, as DotAny Text's are
function popUnder(b, items, pick, fill) {
  shell.openPop(b, fill || items, pick);
  if (!menuOpen()) return;
  const pop = toolMenu(),
    r = b.getBoundingClientRect(),
    w = pop.offsetWidth;
  pop.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.left + r.width / 2 - w / 2)) + 'px';
  pop.style.top = r.bottom + 8 + 'px';
  pop.style.bottom = 'auto';
  pop.style.transformOrigin = '50% 0';
}
const typHere = () => isTyp(fileName);
const chapHere = () => !typHere() && project && chapterly(textOf(project.main));

// the heading the caret's line is, made another level or plain words again
// five levels, as LaTeX has them below \part: \section to \subparagraph, or \chapter to \paragraph in a chaptered document
const segs = [
  ['0', '正文'],
  ['1', 'H1'],
  ['2', 'H2'],
  ['3', 'H3'],
  ['4', 'H4'],
  ['5', 'H5'],
].map(([k, t_]) => {
  const b = barBtn(
    'sg',
    t_,
    { '正文': '正文段落', H1: '一级标题', H2: '二级标题', H3: '三级标题', H4: '四级标题', H5: '五级标题' }[t_],
    null,
    () => setLineHeading(+k)
  );
  b.dataset.k = k === '0' ? 'p' : 'h' + k;
  b.dataset.level = k;
  seg.appendChild(b);
  return b;
});
// the caret's line can become a heading: words in the body, not a command, an environment or a formula
const lineHeadable = (s, line) => headable(s.doc.sliceString(0, line.from), line.text, typHere(), chapHere());
function setLineHeading(level) {
  const s = view.state,
    line = s.doc.lineAt(s.selection.main.head),
    was = headingOf(line.text, typHere(), chapHere());
  if (!lineHeadable(s, line)) return;
  const next = setHeading(line.text, was === level ? 0 : level, typHere(), chapHere());
  if (next === line.text) return;
  // the caret stays with the words it was in
  const words = (tx) => {
    const m = typHere() ? /^\s*(=+\s*)?/.exec(tx) : /^\s*(\\\w+\*?\{)?/.exec(tx);
    return m[0].length;
  };
  const off = Math.max(0, s.selection.main.head - line.from - words(line.text));
  const at =
    line.from + Math.min(words(next) + off, next.length - (typHere() ? 0 : next.endsWith('}') && level ? 1 : 0));
  view.dispatch({
    changes: { from: line.from, to: line.to, insert: next },
    selection: { anchor: Math.max(line.from, at) },
    effects: settle.of(null),
  });
}

// words made bold or italic: Ctrl+B and Ctrl+I's own commands
const bBold = barBtn('tb', icon('bold'), '加粗', '加粗 · {Mod+B}', () => wrapWith(view, 'bf'));
const bItalic = barBtn('tb', icon('italic'), '斜体', '斜体 · {Mod+I}', () => wrapWith(view, 'it'));

// a list: the lines chosen become its items; in a list already, a new item under the caret's line
function putList(ordered) {
  const s = view.state,
    r = s.selection.main;
  if (typHere()) {
    const mark = ordered ? '+ ' : '- ',
      a = s.doc.lineAt(r.from).number,
      z = s.doc.lineAt(r.to).number,
      changes = [];
    const ls = [];
    for (let n = a; n <= z; n++) ls.push(s.doc.line(n));
    const all = ls.every((l) => l.text.trimStart().startsWith(mark));
    for (const l of ls) {
      const lead = /^\s*/.exec(l.text)[0].length;
      changes.push(
        all
          ? { from: l.from + lead, to: l.from + lead + 2 }
          : { from: l.from + lead, to: l.from + lead + (/^[-+] /.test(l.text.slice(lead)) ? 2 : 0), insert: mark }
      );
    }
    view.dispatch({ changes, effects: settle.of(null) });
    return;
  }
  const env = ordered ? 'enumerate' : 'itemize';
  if (inList(s, r.head)) {
    insertBlock('\\item ', '\\item ');
    return;
  }
  if (!r.empty) {
    const a = s.doc.lineAt(r.from),
      z = s.doc.lineAt(r.to),
      indent = /^\s*/.exec(a.text)[0];
    const items = s
      .sliceDoc(a.from, z.to)
      .split('\n')
      .filter((l) => l.trim())
      .map((l) => indent + '  \\item ' + l.trim());
    const text = `${indent}\\begin{${env}}\n${items.join('\n')}\n${indent}\\end{${env}}`;
    view.dispatch({
      changes: { from: a.from, to: z.to, insert: text },
      selection: { anchor: a.from + text.length - `\\end{${env}}`.length - indent.length - 1 },
      effects: settle.of(null),
    });
    return;
  }
  insertBlock(`\\begin{${env}}\n  \\item \n\\end{${env}}`, '\\item ');
}
// whether a point is inside an itemize or enumerate still open there
function inList(s, pos) {
  const before = s.sliceDoc(Math.max(0, pos - 6000), pos);
  const open = (before.match(/\\begin\{(itemize|enumerate|description)\}/g) || []).length,
    shut = (before.match(/\\end\{(itemize|enumerate|description)\}/g) || []).length;
  return open > shut;
}
const listKind = (s, pos) => {
  const before = s.sliceDoc(Math.max(0, pos - 6000), pos),
    stack = [];
  for (const m of before.matchAll(/\\(begin|end)\{(itemize|enumerate)\}/g)) {
    if (m[1] === 'begin') stack.push(m[2]);
    else stack.pop();
  }
  return stack[stack.length - 1] || '';
};
const bUl = barBtn('tb', icon('list'), '无序列表', '无序列表', () => putList(false));
const bOl = barBtn('tb', icon('ordered'), '有序列表', '有序列表', () => putList(true));

// a picture from the computer, put in as one pasted is; a three-line table to fill in
const picPicker = document.createElement('input');
picPicker.type = 'file';
picPicker.accept = 'image/png,image/jpeg,image/gif,image/webp,image/bmp';
picPicker.hidden = true;
document.body.appendChild(picPicker);
picPicker.addEventListener('change', () => {
  const f = picPicker.files[0];
  picPicker.value = '';
  if (f && opened) addPicture(f, f.name);
});
const bImg = barBtn('tb', icon('image'), '插入图片', '插入图片', () => picPicker.click());
// a table of the size picked, its first row the heads; inside a tabular already, only its rows
function putTable(rows, cols) {
  const cells = Array.from({ length: rows }, () => Array(cols).fill(''));
  if (typHere()) insertBlock(typstTable(cells), 'caption: [');
  else if (inTabular(view.state.sliceDoc(0, view.state.selection.main.from)))
    view.dispatch(view.state.replaceSelection(tableRows(cells)), { effects: settle.of(null) });
  else {
    insertBlock(tableOf(cells), '\\caption{');
    needPackage('booktabs');
  }
}
// the size is picked on a grid under the button, as many rows and columns as the cells up to the pointer
const GRID = 8;
function pickTable(b) {
  popUnder(
    b,
    [],
    () => {},
    (box) => {
      const grid = el('div', 'tgrid'),
        size = el('span', 'tgrid-n'),
        cells = [];
      for (let r = 0; r < GRID; r++)
        for (let c = 0; c < GRID; c++) {
          const i = el('i');
          i.dataset.r = r;
          i.dataset.c = c;
          cells.push(i);
        }
      grid.append(...cells);
      const mark = (r, c) => {
        cells.forEach((i) => i.classList.toggle('on', +i.dataset.r <= r && +i.dataset.c <= c));
        size.textContent = r < 0 ? T('表格大小') : T('{rows} 行 × {cols} 列', { rows: r + 1, cols: c + 1 });
      };
      const at = (e) => e.target.closest('.tgrid i');
      grid.addEventListener('pointermove', (e) => {
        const i = at(e);
        if (i) mark(+i.dataset.r, +i.dataset.c);
      });
      grid.addEventListener('pointerleave', () => mark(-1, -1));
      grid.addEventListener('mousedown', (e) => e.preventDefault());
      grid.addEventListener('click', (e) => {
        const i = at(e);
        if (!i) return;
        sound();
        closePop();
        putTable(+i.dataset.r + 1, +i.dataset.c + 1);
        view.focus();
      });
      mark(-1, -1);
      box.append(grid, size);
    }
  );
}
const bTable = barBtn('tb', icon('table'), '插入表格', '插入表格', pickTable);

// a formula: one in the line (Alt+=, as in Word), or one set apart with its number (Alt+Shift+=)
function putFormula(display) {
  const s = view.state,
    r = s.selection.main,
    text = s.sliceDoc(r.from, r.to);
  if (display) {
    if (typHere()) insertBlock(`$ ${text} $ <eq:>`, '$ ');
    else {
      insertBlock(`\\begin{equation}\n  ${text}\n  \\label{eq:}\n\\end{equation}`, '\\begin{equation}\n  ' + text);
    }
    return true;
  }
  const [open, shut] = typHere() ? ['$', '$'] : ['\\(', '\\)'];
  view.dispatch({
    changes: { from: r.from, to: r.to, insert: open + text + shut },
    selection: { anchor: r.from + open.length + text.length },
    effects: settle.of(null),
  });
  return true;
}
const bMath = barBtn('tb', icon('pi'), '插入公式', '插入公式 · Alt+=', (b) =>
  popUnder(
    b,
    [
      { value: 'in', label: '行内公式', hint: 'Alt+=' },
      { value: 'apart', label: '编号公式', hint: 'Alt+Shift+=' },
    ],
    (v) => {
      putFormula(v === 'apart');
      view.focus();
    }
  )
);

// what is cited and referred to: the command, and the list of what there is to choose from at once
function putCite(cmd) {
  const s = view.state,
    r = s.selection.main;
  const text = typHere() ? '@' : `\\${cmd}{}`,
    back = typHere() ? 0 : 1;
  view.dispatch({
    changes: { from: r.from, to: r.to, insert: text },
    selection: { anchor: r.from + text.length - back },
    effects: settle.of(null),
  });
  view.focus();
  startCompletion(view);
}
const bCite = barBtn('tb', icon('quote'), '引用文献', '引用文献', () => putCite('cite'));
const bRef = barBtn('tb', icon('link'), '交叉引用', '交叉引用', () =>
  putCite(textOf(project.main).includes('cleveref') ? 'cref' : 'ref')
);
function putFootnote() {
  const s = view.state,
    r = s.selection.main,
    text = s.sliceDoc(r.from, r.to);
  const [open, shut] = typHere() ? ['#footnote[', ']'] : ['\\footnote{', '}'];
  view.dispatch({
    changes: { from: r.from, to: r.to, insert: open + text + shut },
    selection: { anchor: r.from + open.length + text.length },
    effects: settle.of(null),
  });
}
const bNote = barBtn('tb', icon('note'), '脚注', '脚注', putFootnote);

// the references' style: the four every field uses, written where the document says how its references are set
const bRefs = barBtn('tb', icon('refs') + '<span></span>', '参考文献样式', '参考文献样式', (b) => {
  const home = styleHome(),
    now = refStyleOf(textOf(home), isTyp(home)),
    chosen = now.style ? now.style.key : project.refStyle || defaultStyle(textOf(project.main));
  if (!isTyp(project.main) && templateDecides(textOf(project.main))) {
    popUnder(
      b,
      [{ title: '遵循期刊模板' }, { value: '', label: now.name || T('模板默认'), raw: !!now.name, on: true }],
      () => {}
    );
    return;
  }
  popUnder(
    b,
    REF_STYLES.map((x) => ({ value: x.key, label: x.label, on: x.key === chosen })),
    (k) => chooseStyle(k)
  );
});
// the file that says how the references are set: the one with \bibliographystyle, biblatex or #bibliography
function styleHome() {
  const main = project.main;
  if (refStyleOf(textOf(main), isTyp(main)).how !== 'none') return main;
  return textFiles().find((f) => refStyleOf(textOf(f), isTyp(f)).how !== 'none') || main;
}
function chooseStyle(key) {
  const home = styleHome(),
    typ = isTyp(home),
    now = refStyleOf(textOf(home), typ),
    bib = project.files.find(isBib);
  project.refStyle = key;
  if (now.how === 'none') {
    // no references yet: the style waits for the first one, which brings the lines that list them
    if (!bib) {
      say(T('添加首篇文献时将应用此样式。'));
      syncBar();
      return;
    }
    withReferences(bib);
    syncBar();
    return;
  }
  const changes = setRefStyle(textOf(home), key, typ);
  // the packages a style needs go in the main file's preamble; the style line stays where it is written
  const own = changes.filter((c) => !c.main || home === project.main),
    pkgs = home === project.main ? [] : setRefStyle(textOf(project.main), key, false).filter((c) => c.main);
  if (own.length) editFile(home, own);
  if (pkgs.length) editFile(project.main, pkgs);
  noteDirty();
  soon();
  syncBar();
}
// a document citing from a .bib that doesn't list its references yet gets the lines that do, in its style
function withReferences(bib) {
  if (!project || !bib) return false;
  const main = project.main,
    typ = isTyp(main),
    text = textOf(main);
  if (textFiles().some((f) => refStyleOf(textOf(f), isTyp(f)).how !== 'none')) return false;
  const changes = withBibliography(
    text,
    typ ? bib : bib.replace(/\.bib$/i, '') + '.bib',
    project.refStyle || defaultStyle(text),
    typ
  );
  if (!changes.length) return false;
  editFile(main, changes);
  return true;
}

// while the caret is in a formula, DotAny Text's formula tools stand in the bar's place
const eqTools = el('div', 'eq-tools');
const GREEK = [
  ['α', 'alpha'],
  ['β', 'beta'],
  ['γ', 'gamma'],
  ['δ', 'delta'],
  ['ε', 'epsilon'],
  ['θ', 'theta'],
  ['λ', 'lambda'],
  ['μ', 'mu'],
  ['π', 'pi'],
  ['ρ', 'rho'],
  ['σ', 'sigma'],
  ['φ', 'phi'],
  ['ω', 'omega'],
  null,
  ['Δ', 'Delta'],
  ['Σ', 'Sigma'],
  ['Ω', 'Omega'],
];
// each sign as LaTeX writes it, and as Typst does
const SIGNS = [
  ['±', 'pm', 'plus.minus'],
  ['×', 'times', 'times'],
  ['÷', 'div', 'div'],
  ['⋅', 'cdot', 'dot'],
  null,
  ['≤', 'le', '<='],
  ['≥', 'ge', '>='],
  ['≠', 'ne', '!='],
  ['≈', 'approx', 'approx'],
  null,
  ['∞', 'infty', 'infinity'],
  ['∂', 'partial', 'diff'],
  ['→', 'to', '->'],
  ['∈', 'in', 'in'],
];
// a template with boxes to fill, Tab going from one to the next; what was chosen goes in the first box
const MATH_TPL = {
  frac: ['\\frac{${1}}{${2}}', '(${1})/(${2})'],
  sup: ['^{${1}}', '^(${1})'],
  sub: ['_{${1}}', '_(${1})'],
  root: ['\\sqrt{${1}}', 'sqrt(${1})'],
  sum: ['\\sum_{${1}}^{${2}} ', 'sum_(${1})^(${2}) '],
  int: ['\\int_{${1}}^{${2}} ', 'integral_(${1})^(${2}) '],
  paren: ['\\left( ${1} \\right)', '(${1})'],
  matrix: ['\\begin{pmatrix} ${1} & ${2} \\\\ ${3} & ${4} \\end{pmatrix}', 'mat(${1}, ${2}; ${3}, ${4})'],
};
function putMath(k) {
  const s = view.state,
    r = s.selection.main,
    chosen = s.sliceDoc(r.from, r.to);
  let tpl = MATH_TPL[k][typHere() ? 1 : 0];
  // a fraction takes everything touching it, so one put after a letter is kept apart by a space
  if (k === 'frac' && typHere() && /[\p{L}\p{N})\]]/u.test(s.sliceDoc(r.from - 1, r.from))) tpl = ' ' + tpl;
  if (chosen) {
    // the chosen part fills the first box; the caret waits in the next
    const plain = tpl.replace(/\$\{1\}/, '\u0001').replace(/\$\{\d\}/g, '\u0002');
    const text = plain.replace('\u0001', chosen),
      at = text.indexOf('\u0002');
    view.dispatch({
      changes: { from: r.from, to: r.to, insert: text.replace(/\u0002/g, '') },
      selection: { anchor: r.from + (at < 0 ? text.length : at) },
      effects: settle.of(null),
    });
  } else snippet(tpl + '${0}')(view, null, r.from, r.to);
  view.focus();
}
function signMenu(list, typ) {
  return (b) =>
    popUnder(
      b,
      list.map((x) =>
        x
          ? { value: typHere() ? x[typ] : '\\' + x[1], label: x[0], hint: typHere() ? x[typ] : '\\' + x[1], raw: true }
          : { sep: true }
      ),
      (v) => {
        const s = view.state,
          r = s.selection.main,
          next = s.sliceDoc(r.to, r.to + 1);
        // a name that runs into the letter after it would be another name
        const text = v + (/[A-Za-z]/.test(next) ? ' ' : '');
        view.dispatch({
          changes: { from: r.from, to: r.to, insert: text },
          selection: { anchor: r.from + text.length },
          effects: settle.of(null),
        });
        view.focus();
      }
    );
}
const mt = (n, label, k) => barBtn('tb', icon(n), label, label, () => putMath(k));
eqTools.append(
  barGroup([
    mt('frac', '分式', 'frac'),
    mt('sup', '上标', 'sup'),
    mt('sub', '下标', 'sub'),
    mt('root', '根号', 'root'),
  ]),
  el('i', 'sep'),
  barGroup([
    mt('sum', '求和', 'sum'),
    mt('integral', '积分', 'int'),
    mt('paren', '括号', 'paren'),
    mt('matrix', '矩阵', 'matrix'),
  ]),
  el('i', 'sep'),
  barGroup([
    barBtn(
      'tb',
      icon('greek'),
      '希腊字母',
      '希腊字母',
      signMenu(
        GREEK.map((x) => x && [x[0], x[1], x[1]]),
        2
      )
    ),
    barBtn('tb', icon('signs'), '运算符号', '运算符号', signMenu(SIGNS, 2)),
  ])
);
bar.append(
  seg,
  el('i', 'sep'),
  barGroup([bBold, bItalic]),
  el('i', 'sep'),
  barGroup([bUl, bOl]),
  el('i', 'sep'),
  barGroup([bImg, bTable, bMath]),
  el('i', 'sep'),
  barGroup([bCite, bRef, bNote, bRefs]),
  eqTools
);

// whether the caret is in a formula: LaTeX's as the formula tip finds it, Typst's between its $ marks
function inFormula(s) {
  const pos = s.selection.main.head;
  if (!typHere()) return !!mathAt(s.doc.toString(), pos);
  const line = s.doc.lineAt(pos);
  let para = line.number;
  while (para > 1 && s.doc.line(para - 1).text.trim()) para--;
  const before = s
    .sliceDoc(s.doc.line(para).from, pos)
    .replace(/\\\$/g, '')
    .replace(/\/\/.*$/gm, '');
  return (before.match(/\$/g) || []).length % 2 === 1;
}
// the word the caret is in a command of: \textbf{...} or Typst's *...*
function insideCmd(s, names) {
  const pos = s.selection.main.head,
    line = s.doc.lineAt(pos),
    before = line.text.slice(0, pos - line.from);
  if (typHere()) {
    const mark = names === 'bf' ? '*' : '_';
    return (before.replace(/\\./g, '').split(mark).length - 1) % 2 === 1;
  }
  const re = new RegExp(
    '\\\\(?:text|math)'
      + names
      + '\\{|\\\\(?:'
      + (names === 'bf' ? 'bfseries|bm|boldsymbol' : 'emph|itshape')
      + ')\\b\\{?',
    'g'
  );
  let open = false;
  for (const m of before.matchAll(re)) {
    // the command's braces: still open where the caret is
    let depth = 0,
      shut = false;
    for (let i = m.index + m[0].length - 1; i < before.length; i++) {
      if (before[i] === '{') depth++;
      else if (before[i] === '}' && --depth === 0) {
        shut = true;
        break;
      }
    }
    if (!shut) open = true;
  }
  return open;
}
let placedPill = '',
  barFrame = 0;
function syncBar() {
  if (!barFrame)
    barFrame = requestAnimationFrame(() => {
      barFrame = 0;
      drawBar();
    });
}
function drawBar() {
  if (!opened) return;
  const s = view.state,
    math = !isBib(fileName) && inFormula(s);
  root.classList.toggle('eq-editing', math);
  root.classList.toggle('no-bar', isBib(fileName));
  if (math || isBib(fileName)) return;
  const caretLine = s.doc.lineAt(s.selection.main.head),
    can = lineHeadable(s, caretLine);
  const level = can ? String(headingOf(caretLine.text, typHere(), chapHere())) : '';
  // on a line that can't be a heading the track is shown unavailable, the way the family dims a locked bar
  seg.classList.toggle('off', !can);
  segs.forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.level === level));
    b.disabled = !can;
  });
  const on = segs.find((b) => b.dataset.level === level),
    at = on ? on.offsetLeft + ',' + on.offsetWidth : '';
  if (at !== placedPill) {
    placedPill = at;
    segPill.style.opacity = on ? 1 : 0;
    if (on) {
      segPill.style.transform = `translateX(${on.offsetLeft}px)`;
      segPill.style.width = on.offsetWidth + 'px';
    }
  }
  bBold.setAttribute('aria-pressed', String(insideCmd(s, 'bf')));
  bItalic.setAttribute('aria-pressed', String(insideCmd(s, 'it')));
  const kind = typHere() ? '' : listKind(s, s.selection.main.head);
  bUl.setAttribute('aria-pressed', String(kind === 'itemize'));
  bOl.setAttribute('aria-pressed', String(kind === 'enumerate'));
  // the references' style, as the button's word
  const home = styleHome(),
    now = refStyleOf(textOf(home), isTyp(home));
  const style =
    now.style
    || (now.how === 'none'
      ? REF_STYLES.find((x) => x.key === (project.refStyle || defaultStyle(textOf(project.main))))
      : null);
  const word =
    !isTyp(project.main) && templateDecides(textOf(project.main)) ? T('期刊样式') : style ? T(style.short) : now.name;
  bRefs.lastChild.textContent = word;
}

// ---------- the formula the caret is in, set above it as it will look ----------
// set by KaTeX at once, without waiting for the pages; while it can't be set (half written), the last look stays, faded
function tipFor(s) {
  const r = s.selection.main;
  if (!opened || !r.empty || isTyp(fileName)) return null;
  const m = mathAt(s.doc.toString(), r.head);
  if (!m || !worthShowing(m.tex)) return null;
  const look = lookOf(m);
  if (!look) return null;
  // a displayed formula gets it under its last line, so the lines above stay readable; one in a line, above it.
  // CodeMirror counts the editor's left scroll margin as out of sight, and a formula can start at the very left, so
  // the box isn't hidden by that measure. The same create keeps the same box.
  return { pos: m.display ? m.to : m.from, above: !m.display, clip: false, create: tipCreate, from: m.from, look };
}
function lookOf(m) {
  if (tipCache && tipCache.from === m.from && tipCache.tex === m.tex) return tipCache.look;
  const k = katexOf(m.display ? `\\[${m.tex}\\]` : `$${m.tex}$`),
    shown = k && (k.closest('.katex-display') || k);
  let look = null;
  if (shown) {
    look = { node: shown, stale: false };
    tipGood = { from: m.from, node: shown };
  } else if (tipGood && tipGood.from === m.from) look = { node: tipGood.node, stale: true };
  tipCache = { from: m.from, tex: m.tex, look };
  return look;
}
function fillTip(s) {
  const t = s.field(mathTip);
  if (!t) return;
  tipBox.classList.toggle('up', t.above);
  // to another formula it moves rather than jumps; only then, so it keeps to the text while the editor scrolls
  if (tipAt && tipAt.from !== t.from && !reduce) {
    tipBox.classList.add('glide');
    clearTimeout(glideT);
    glideT = setTimeout(() => tipBox.classList.remove('glide'), 260);
  }
  if (!tipAt || tipAt.look !== t.look) {
    const was = tipAt && !reduce ? tipBox.getBoundingClientRect() : null;
    if (tipIn.firstChild !== t.look.node) {
      tipIn.replaceChildren(t.look.node);
      if (was && performance.now() - tipSwapped > 200)
        tipIn.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 240, easing: EASE });
      tipSwapped = performance.now();
    }
    tipBox.classList.toggle('stale', t.look.stale);
    if (was) resizeTip(was);
  }
  tipAt = t;
}
// from the size it had to the size of what it shows now
function resizeTip(a) {
  for (const x of tipBox.getAnimations()) if (x.id === 'size') x.cancel();
  const b = tipBox.getBoundingClientRect();
  if (Math.abs(a.width - b.width) < 1 && Math.abs(a.height - b.height) < 1) return;
  const size = (r) => ({ width: r.width + 'px', height: r.height + 'px' });
  tipBox.animate([size(a), size(b)], { duration: 240, easing: EASE, id: 'size' });
}

// ---------- the pages: set a moment after the writing stops, and the last good pages stay while a line is wrong ----------
const PAGE_W = 794,
  PAGE_H = 1123,
  MARGIN = 94; // A4 at 96 dpi, 2.5 cm margins
let timer = 0,
  problem = null,
  shownSrc = null;
function soon() {
  clearTimeout(timer);
  timer = setTimeout(setNow, 380);
}
const PAGE_CSS = `
:host { display: block; }
.pages { display: flex; flex-direction: column; align-items: center; gap: 16px; padding: 20px 0 40px; transform-origin: 50% 0; transition: opacity 240ms cubic-bezier(.2,.7,.2,1); }
.pages.stale { opacity: .34; }
.pg { position: relative; flex: none; box-sizing: border-box; width: ${PAGE_W}px; height: ${PAGE_H}px; padding: ${MARGIN}px ${MARGIN}px 0; overflow: hidden; background: #fff; color: #000; box-shadow: 0 1px 2px rgb(0 0 0 / 12%), 0 2px 18px rgb(0 0 0 / 10%); }
.pg .body { width: auto !important; margin: 0 !important; }
.pg-no { position: absolute; left: 0; right: 0; bottom: 48px; text-align: center; font: 12pt "Computer Modern Serif", serif; }
.pg.measure { position: absolute; visibility: hidden; left: 0; top: 0; height: auto; }
/* Chinese in the fonts ctex uses: SimSun on Windows, Songti on macOS. Source Han Serif comes after them: installed in one weight only (often Heavy), it would set all the text in that weight */
.cjk-serif, .body, .title, .author, .date { font-family: "Computer Modern Serif", SimSun, "Songti SC", "Source Han Serif SC", "Noto Serif CJK SC", serif; }
.tx-bib { margin-top: 3.5ex; }
.tx-bib-h { font-size: calc(1.4 * var(--size)); font-weight: bold; margin: 0 0 2.3ex; }
.tx-ref { display: grid; grid-template-columns: 2.4em 1fr; margin-bottom: .6ex; text-align: justify; }
[data-l], .sl, .pg.pdf { cursor: text; }
.pg.pdf { padding: 0; height: auto; }
.pg.pdf canvas { display: block; width: 100%; height: 100%; }
.hl { position: absolute; border-radius: 3px; pointer-events: none; }
.flash { animation: flash 1200ms cubic-bezier(.2,.7,.2,1); border-radius: 3px; }
@keyframes flash { from { background: rgb(255 106 0 / 18%); } to { background: transparent; } }
`;
// ---------- the typesetting kit: downloaded once, the first time the program opens ----------
// The engines and the packages most papers use come down on their own (src-tauri/src/kit.rs) while the window works:
// until they are in, LaTeX.js sets the pages. The card is DotAny Archive's progress: a 2px line, the orange mark where
// it has got to, the words and the percentage above, a button when it stopped.
const kitCard = el('div', 'kit'),
  kitTop = el('div', 'ar-prog-top'),
  kitName = el('span', 'ar-prog-name dyn'),
  kitPct = el('span', 'ar-prog-pct dyn'),
  kitBtns = el('div', 'ar-prog-btns'),
  kitLine = el('div', 'ar-line'),
  kitFill = el('i', 'ar-fill'),
  kitNow = el('i', 'ar-now');
kitLine.append(kitFill, kitNow);
kitTop.append(kitName, kitPct, kitBtns);
kitCard.append(kitTop, kitLine);
kitCard.id = 'kit';
shell.place(kitCard);
shell.translates(kitCard);
const MB = (b) => num(Math.round(b / 1048576));
let kit = null,
  kitShown = 0,
  kitTarget = 0,
  kitRaf = 0,
  kitLast = 0,
  kitPoll = 0;
function kitPaint() {
  kitFill.style.transform = `scaleX(${kitShown})`;
  kitNow.style.transform = `translateX(${kitShown * kitLine.clientWidth}px)`;
  kitPct.textContent =
    kit && (kit.state === 'getting' || kit.state === 'unpacking') ? Math.round(kitShown * 100) + '%' : '';
}
function kitTick(t) {
  const dt = Math.min(64, t - (kitLast || t));
  kitLast = t;
  kitShown += (kitTarget - kitShown) * (1 - Math.exp(-dt / 70));
  kitPaint();
  kitRaf = Math.abs(kitTarget - kitShown) > 0.0005 ? requestAnimationFrame(kitTick) : 0;
}
// the words for where it stands; the sizes follow the download
function kitWords() {
  if (!kit) return;
  const s = kit.state,
    why = kit.why;
  kitName.textContent =
    s === 'getting'
      ? T('正在下载排版组件（仅首次启动）') + ' · ' + MB(kit.got) + ' / ' + MB(kit.total) + ' MB'
      : s === 'unpacking'
        ? T('正在安装排版组件')
        : s === 'ready'
          ? T('排版组件已就绪')
          : why === 'offline'
            ? T('网络不可用；排版组件需联网下载。')
            : why === 'offline-mode'
              ? T('内网模式已开启；排版组件需联网下载。')
              : why === 'space'
                ? T('磁盘空间不足；排版组件未能安装。')
                : T('排版组件下载失败。');
}
function kitButton() {
  const b = el('button', 'btn primary dyn', T('重试'));
  b.type = 'button';
  b.id = 'kitRetry';
  b.dataset.k = '重试';
  b.addEventListener('mousedown', (e) => e.preventDefault());
  b.addEventListener('click', () => {
    sound();
    kitGo(be.kitStart);
  });
  return b;
}
function kitSee(next) {
  const was = kit && kit.state;
  kit = next;
  const working = next.state === 'getting' || next.state === 'unpacking';
  // the line counts the download, then the unpacking, each from the start
  kitTarget = next.total ? Math.min(1, next.got / next.total) : 0;
  if (next.state === 'unpacking' && was !== 'unpacking') {
    kitShown = 0;
    kitTarget = next.got / next.total;
  }
  if (next.state === 'ready') kitTarget = 1;
  kitWords();
  kitCard.classList.toggle('done', next.state === 'ready');
  if (next.state === 'stopped' && was !== 'stopped') {
    kitBtns.replaceChildren(kitButton());
    if (!reduce) kitBtns.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 240, easing: EASE });
  } else if (next.state !== 'stopped') kitBtns.replaceChildren();
  if (!kitRaf) kitRaf = requestAnimationFrame(kitTick);
  kitPaint();
  root.classList.toggle('kit-on', next.state !== 'ready' || (was !== null && was !== 'ready'));
  clearTimeout(kitPoll);
  if (working) kitPoll = setTimeout(() => kitGo(be.kitStatus), 250);
  if (next.state === 'ready' && was && was !== 'ready') {
    // the engine is in: the pages are set by it from now on, and the card goes
    engine = null;
    shownSrc = null;
    setNow();
    kitPoll = setTimeout(() => root.classList.remove('kit-on'), reduce ? 0 : 1600);
  }
}
async function kitGo(ask) {
  let next;
  try {
    next = await ask();
  } catch {
    return;
  }
  kitSee(next);
}
// back on the network after it stopped for want of one: again, by itself
addEventListener('online', () => {
  if (kit && kit.state === 'stopped') kitGo(be.kitStart);
});
// offline mode turned off in DotAny's settings: what stopped for it comes down now
shell.onSettings(() => {
  if (kit && kit.state === 'stopped' && kit.why === 'offline-mode' && store.get('dotany-offline') !== 'on')
    kitGo(be.kitStart);
});

// ---------- a TeX distribution and a Typst installed on the computer ----------
// The program finds them when it starts (src-tauri/src/app.rs, `typesetter`) and sets papers with them, downloading
// only what of the kit they leave. When it finds any, General in the settings has a switch for them,
// on unless turned off; off, the kit's engines set every paper, and whatever of the kit is missing comes down.
const OWN_KEY = 'dotany-academic-own';
be.typesetter().then(
  (t) => {
    if (!t || (!t.tex && !t.typst)) return;
    shell.settingRow('general', {
      id: 'ownTools',
      title: '使用本机已安装的 TeX 与 Typst',
      get: () => store.get(OWN_KEY) !== 'off',
      set: async (on) => {
        store.set(OWN_KEY, on ? null : 'off');
        try {
          await be.typesetter(on);
        } catch {
          return;
        }
        // the paper is set again by what sets it now
        kitGo(be.kitStart);
        engine = null;
        shownSrc = null;
        setNow();
      },
    });
  },
  () => {}
);

// ---------- the engine: the program's Tectonic or Typst sets the project, and pdf.js draws its PDF ----------
// Where the engine isn't there, LaTeX.js stands in, as before. SyncTeX says where each line landed, so the page and the
// source still point at each other.
let engine = null,
  sync = null,
  pdfjs = null,
  engineRun = 0;
// the pages last shown, as pdf.js holds them: the Word copy measures its page from them
let shownPdf = null;
async function loadPdfjs() {
  if (!pdfjs) {
    pdfjs = await import('pdfjs-dist/build/pdf.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = PDF_WORKER;
  }
  return pdfjs;
}
const own = (f) => !!f && project.files.includes(f);
// The program keeps the project between runs; only a text file that changed since it last had it goes across again,
// and the pictures it reads itself, once. One that doesn't know the project (started again) asks for all of it.
const sentText = new Map();
let sentFor = null;
async function sendTexts(all) {
  const enc = new TextEncoder();
  for (const f of all)
    if (sentText.get(f.name) !== f.text) {
      await be.stageFile(f.name, enc.encode(f.text));
      sentText.set(f.name, f.text);
    }
}
async function run(finalCopy) {
  const all = project.files.map((f) => ({ name: f, text: textOf(f) }));
  // a .bib opened on its own beside a document that names one: the document cites from it
  const wants = /\\bibliography\{([^},]+)/.exec(assembleDoc().text);
  if (wants && !project.files.some(isBib) && bibLoaded)
    all.push({ name: wants[1].trim().replace(/\.bib$/, '') + '.bib', text: bibLoaded });
  if (sentFor !== project) {
    sentText.clear();
    sentFor = project;
  }
  const names = [...all.map((f) => f.name), ...assets.keys()];
  await sendTexts(all);
  let r = await be.typeset(project.main, names, finalCopy);
  if (r.status === 'resend') {
    sentText.clear();
    await sendTexts(all);
    r = await be.typeset(project.main, names, finalCopy);
  }
  return r;
}
async function engineSet(key, settling = 0) {
  const my = ++engineRun;
  let r;
  try {
    r = await run(false);
  } catch {
    r = { status: 'noengine' };
  }
  if (my !== engineRun || !opened) return;
  if (r.status === 'noengine' || r.status === 'resend') {
    engine = false;
    setNow();
    return;
  }
  engine = true;
  if (r.status === 'offline') {
    showProblem({ key: 'offline', pkg: r.package, file: project.main, line: 0 });
    return;
  }
  // the installed TeX doesn't have a package (or biber): installed with its own program, or the kit sets the paper
  if (r.status === 'uninstalled') {
    showProblem({ key: 'uninstalled', pkg: r.package, tool: r.manager, file: project.main, line: 0 });
    return;
  }
  if (r.status === 'stopped') {
    const p = {
      ...(r.typst ? typstProblem(r.message || '') : engineProblem(r)),
      file: own(r.file) ? r.file : project.main,
      // a stop inside a package's own file has a line number of that file, not of the main one
      line: own(r.file) ? r.line : 0,
      raw: r.message,
    };
    // fontspec reports a font it can't find where the fonts are loaded, not where it is named; point at the naming
    if (p.key === 'font')
      for (const f of textFiles()) {
        const i = textOf(f)
          .split('\n')
          .findIndex((l) => /\\set\w*font/.test(l) && l.includes(p.font));
        if (i >= 0) {
          p.file = f;
          p.line = i + 1;
          break;
        }
      }
    showProblem(p);
    return;
  }
  const lib = await loadPdfjs();
  let data;
  try {
    data = new Uint8Array(await be.typesetPdf(r.run));
  } catch {
    return;
  }
  if (my !== engineRun || !data.length) return;
  const pdf = await lib.getDocument({ data, isEvalSupported: false, useSystemFonts: false, ...PDF_DATA }).promise;
  shownPdf = pdf;
  // The sheets in sight are drawn before any is shown, so what the writer looks at changes at once. The others keep
  // the last drawing of their page until their own is ready, a moment later.
  const wrap = el('div', 'pages'),
    sharp = (devicePixelRatio || 1) * 1.5,
    todo = [];
  const old = [...shadow.querySelectorAll('.pg')],
    box = paper.getBoundingClientRect();
  const seen = old.map((p) => {
    const b = p.getBoundingClientRect();
    return b.bottom > box.top - b.height && b.top < box.bottom + b.height;
  });
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i),
      vp = page.getViewport({ scale: PAGE_W / page.getViewport({ scale: 1 }).width });
    const pg = el('div', 'pg pdf');
    pg.style.height = vp.height + 'px';
    pg.dataset.w = vp.width / vp.scale;
    pg.dataset.h = vp.height / vp.scale;
    const draw = async () => {
      const c = el('canvas');
      c.width = Math.round(vp.width * sharp);
      c.height = Math.round(vp.height * sharp);
      await page.render({ canvasContext: c.getContext('2d'), viewport: page.getViewport({ scale: vp.scale * sharp }) })
        .promise;
      pg.replaceChildren(c);
    };
    wrap.appendChild(pg);
    if (!old.length || seen[i - 1] || (i > old.length && seen[old.length - 1])) await draw();
    else {
      const c = old[i - 1] && old[i - 1].querySelector('canvas');
      if (c) pg.appendChild(c);
      todo.push(draw);
    }
    if (my !== engineRun) return;
  }
  sync = readSync(r.synctex || '');
  shadow.replaceChildren(styleEl(), wrap);
  // a pass that left something to settle keeps the warnings it had: they are said again once it has settled
  shownSrc = key;
  problem = null;
  near = r.near || null;
  setBy = r.by || null;
  if (!r.again) warns = placeWarnings(r.warnings || []);
  fitPages_();
  drawValid(pdf.numPages);
  for (const draw of todo) {
    await draw();
    if (my !== engineRun) return;
  }
  // labels moved or a citation was added: one more pass, if nothing has been written since
  if (r.again && shownSrc === key && settling < 2) engineSet(key, settling + 1);
}

// TeX's words for where it stopped, said as the page says them
function engineProblem(r) {
  const m = r.message || '';
  if (/Undefined control sequence/.test(m)) {
    const c = /\\([A-Za-z]+)\s*$/.exec(r.context || '');
    const pkg =
      c && project && !isTyp(project.main) && (gbtNeeded(c[1]) || packageFor(textOf(project.main), '\\' + c[1], false));
    if (pkg) return { key: 'needs', cmd: '\\' + c[1], pkg };
    if (c) return explain({ message: 'Undefined control sequence \\' + c[1] }, '');
  }
  if (r.offline) return { key: 'offline', pkg: r.package };
  if (m === 'font') return { key: 'font', font: r.font };
  // a picture, a package or a file pulled in that isn't there
  const pic = /Unable to load picture or PDF file '([^']+)'/.exec(m) || /File `([^']+)' not found/.exec(m);
  if (pic) return { key: 'missing', name: pic[1] };
  if (/Package svg Error/.test(m)) return { key: 'svg' };
  if (/Missing \$/.test(m)) return { key: 'dollar' };
  // text, or a line that writes some, above \begin{document} or with that line itself broken
  if (/Missing \\begin\{document\}/.test(m)) return { key: 'nobegin' };
  if (/Missing [{}] inserted|Extra \}|Runaway argument|File ended while scanning/.test(m)) return { key: 'braces' };
  const env = /\\begin\{([^}]+)\}.*ended by|Environment (\S+) undefined/.exec(m);
  const envPkg = env && env[2] && project && !isTyp(project.main) && packageFor(textOf(project.main), env[2], true);
  if (envPkg) return { key: 'needs', cmd: env[2], pkg: envPkg };
  if (env) return { key: 'env', env: env[1] || env[2] };
  return { key: 'other' };
}
// A GB/T 7714 style's reference list writes \doi, \cstr and \eprint for the gbt7714 package to define: with the style
// named in \bibliographystyle but the package not loaded, the first entry with a DOI stops the run on \doi
function gbtNeeded(cmd) {
  if (!/^(doi|cstr|eprint)$/.test(cmd)) return null;
  if (!/^[^%\n]*\\bibliographystyle\s*\{\s*gbt7714/m.test(assembleDoc().text)) return null;
  return withPackage(textOf(project.main), 'gbt7714') ? 'gbt7714' : null;
}
// a point on a sheet, in the PDF's own points
function onSheet(e) {
  const pg = e.composedPath().find((n) => n instanceof Element && n.classList.contains('pdf'));
  if (!pg || !sync) return null;
  const r = pg.getBoundingClientRect(),
    n = [...shadow.querySelectorAll('.pg')].indexOf(pg);
  return {
    pg,
    n,
    x: ((e.clientX - r.left) / r.width) * +pg.dataset.w,
    y: ((e.clientY - r.top) / r.height) * +pg.dataset.h,
  };
}
// TeX credits a displayed formula to the line that ends it; the writer means the one that begins it
const ENDS = /^\s*(\\end\{(equation|align|gather|multline|eqnarray)\*?\}|\\\])/;
function beginOf(file, line) {
  const ls = textOf(file).split('\n');
  if (!ENDS.test(ls[line - 1] || '')) return line;
  for (let i = line - 2; i >= 0; i--)
    if (/\\begin\{(equation|align|gather|multline|eqnarray)\*?\}|\\\[/.test(ls[i])) return i + 1;
  return line;
}
// ---------- the whole document: the main file with every \input and \include written in, and where each line came from ----------
// \input{a} (or \input a), \include{a} and \subfile{a} read from the project's folder, or first from the folder an
// \import moved to; \import{dir}{a} (and \inputfrom, \includefrom) reads dir/a and moves to dir; \subimport{dir}{a} (and
// \subinputfrom, \subincludefrom) does so from the folder it is already in, as the import package does. A line pulls a
// file in only when it has nothing else on it.
const INPUT = /^\s*\\(input|include|subfile)\s*(?:\{([^}]+)\}|([^\s{}%\\]+))\s*(?:%.*)?$/;
const IMPORT = /^\s*\\(sub)?(?:import|inputfrom|includefrom)\*?\{([^}]*)\}\{([^}]+)\}\s*(?:%.*)?$/;
const SUB_INPUT = /^\s*\\sub(?:input|include)from\*?\{([^}]*)\}\{([^}]+)\}\s*(?:%.*)?$/;
function pulledIn(line, base) {
  let m = INPUT.exec(line),
    dir = base,
    file;
  if (m) {
    file = m[2] || m[3];
    if (base && !project.files.includes(tidy(base + file))) dir = '';
    return file ? { name: tidy(dir + file), base } : null;
  }
  if ((m = SUB_INPUT.exec(line))) ((dir = tidy(base + slash(m[1]), true)), (file = m[2]));
  else if ((m = IMPORT.exec(line))) ((dir = tidy((m[1] ? base : '') + slash(m[2]), true)), (file = m[3]));
  else return null;
  return { name: tidy(dir + file), base: dir };
}
function tidy(path, folder) {
  const parts = [];
  for (const p of path.trim().split('/')) {
    if (p === '..') parts.pop();
    else if (p && p !== '.') parts.push(p);
  }
  const name = parts.join('/');
  return folder ? (name ? name + '/' : '') : /\.\w+$/.test(name) ? name : name + '.tex';
}
const slash = (d) => (d && !d.endsWith('/') ? d + '/' : d);
// a file for \subfile: a document of its own that the main file reads only the body of
const SUBFILE = /^[^%]*\\documentclass(\[[^\]]*\])?\{subfiles\}/m;
// a .bib opened on its own: what is cited is looked up in it
let lineFrom = [],
  lineAt = new Map(),
  bibLoaded = '';
function assembleDoc() {
  const lines = [],
    from = [],
    at = new Map();
  let missing = null;
  const walk = (f, depth, base) => {
    const own = [],
      text = textOf(f);
    at.set(f, own);
    // a subfile pulled in gives its body only; its preamble belongs to it when it is set on its own
    const sub = depth > 0 && SUBFILE.test(text);
    let inBody = !sub;
    text.split('\n').forEach((line, i) => {
      if (sub && (!inBody || /^\s*\\end\{document\}/.test(line))) {
        if (/^\s*\\begin\{document\}/.test(line)) inBody = true;
        else if (inBody) inBody = false;
        lines.push('');
        from.push({ file: f, line: i + 1 });
        own[i + 1] = lines.length;
        return;
      }
      const got = depth < 8 && (isTyp(f) ? ((n) => n && { name: n, base })(includedBy(line, f)) : pulledIn(line, base));
      if (got) {
        // the line that pulls a file in stands for that file's first line
        if (project.files.includes(got.name)) {
          own[i + 1] = lines.length + 1;
          walk(got.name, depth + 1, got.base);
          return;
        }
        if (!missing) missing = { file: f, line: i + 1, name: got.name };
        line = '';
      }
      lines.push(line);
      from.push({ file: f, line: i + 1 });
      own[i + 1] = lines.length;
    });
  };
  walk(project.main, 0, '');
  return { text: lines.join('\n'), from, at, missing };
}
const bibSource = () => {
  const b = project.files.find(isBib);
  return b ? textOf(b) : bibLoaded;
};
function setNow() {
  if (!opened) return;
  const doc = assembleDoc(),
    src = doc.text,
    bib = bibSource(),
    key = src + '\u0000' + bib;
  // back to what the pages already show: the pages are right again, only the warning has to go
  if (key === shownSrc) {
    if (problem) {
      problem = null;
      drawValid();
    }
    return;
  }
  lineFrom = doc.from;
  lineAt = doc.at;
  words = isTyp(project.main) ? countTypstWords(src) : countWords(src);
  if (doc.missing) {
    showProblem({ key: 'missing', ...doc.missing });
    return;
  }
  if (isBib(project.main)) return;
  if (engine !== false) {
    engineSet(key);
    return;
  }
  // LaTeX.js sets LaTeX only
  if (isTyp(project.main)) return;
  near = null;
  setBy = null;
  warns = [];
  let out;
  try {
    out = typeset(src, bib);
  } catch (e) {
    const p = explain(e, src),
      w = p.line ? doc.from[p.line - 1] : null;
    showProblem({ ...p, file: w && w.file, line: w && w.line, raw: String(e && e.message) });
    return;
  }
  shownSrc = key;
  problem = null;
  drawValid();
  const wrap = el('div', 'pages'),
    measure = el('div', 'pg measure');
  measure.appendChild(out.frag);
  paper.style.setProperty('--size', out.size);
  shadow.replaceChildren(styleEl(), measure, wrap);
  // the blocks of the document are laid one under the other and cut into pages where a page is full
  const blocks = [...(measure.querySelector('.body') || measure).children],
    room = PAGE_H - 2 * MARGIN - 40;
  const pages = [];
  let pg = null,
    used = 0;
  const newPage = () => {
    pg = el('div', 'pg');
    const b = el('div', 'body');
    pg.appendChild(b);
    pg.body_ = b;
    pages.push(pg);
    used = 0;
  };
  newPage();
  const tops = blocks.map((b) => b.getBoundingClientRect().top),
    ends = blocks.map((b, i) => (i + 1 < blocks.length ? tops[i + 1] : b.getBoundingClientRect().bottom));
  // a heading never stays alone at the foot of a page: it goes over with what follows it
  const isHead = (b) => /^H[1-6]$/.test(b.tagName);
  blocks.forEach((b, i) => {
    const h = ends[i] - tops[i],
      next = isHead(b) && i + 1 < blocks.length ? ends[i + 1] - tops[i + 1] : 0;
    if (used + h + Math.min(next, 80) > room && used > 0) newPage();
    pg.body_.appendChild(b);
    used += h;
  });
  pages.forEach((p, i) => p.appendChild(el('div', 'pg-no', String(i + 1))));
  measure.remove();
  wrap.append(...pages);
  shadow.appendChild(wrap);
  fitPages_();
  drawValid(pages.length, out);
}
let stylesNode = null;
function styleEl() {
  if (!stylesNode) {
    stylesNode = document.createElement('div');
    const l = el('link');
    l.rel = 'stylesheet';
    l.href = LATEX_PAGES_CSS;
    const s = el('style');
    s.textContent = PAGE_CSS;
    stylesNode.append(l, s);
  }
  const box = document.createElement('div');
  box.style.display = 'contents';
  box.append(...[...stylesNode.childNodes].map((n) => n.cloneNode(true)));
  return box;
}
// the sheets keep their own size and are scaled as one to the width of the pane
function fitPages_() {
  const w = shadow.querySelector('.pages');
  if (!w) return;
  const k = Math.min(1.25, (pane.clientWidth - 48) / PAGE_W);
  w.style.zoom = k.toFixed(4);
}
function showProblem(p) {
  problem = p;
  drawValid();
  const w = shadow.querySelector('.pages');
  if (w) w.classList.add('stale');
}
let pageCount = 0,
  near = null,
  // the installed TeX or Typst that set the pages shown ("TeX Live 2025 (pdfLaTeX)"), said last
  setBy = null,
  words = 0;
// what the engine stood in for a pdfLaTeX template (texprep.mjs), said after the page count
const FACE = {
  termes: 'Times',
  pagella: 'Palatino',
  heros: 'Helvetica',
  cursor: 'Courier',
  bonum: 'Bookman',
  schola: 'New Century Schoolbook',
  adventor: 'Avant Garde',
};
function sayNear() {
  if (!near) return [];
  const out = [];
  const gyre = (g) => 'TeX Gyre ' + g[0].toUpperCase() + g.slice(1);
  // the body face first in the log; the sans and mono ones swapped with it aren't worth a mention of their own
  const g = (near.fonts || [])[0];
  if (g) out.push(T('{face} 已替换为 {gyre}', { face: FACE[g], gyre: gyre(g) }));
  // each EPS picture with how it was stood in for: [name, 'preview' | 'frame']
  const eps = (near.eps || []).map((e) => (Array.isArray(e) ? e[1] : e.kind));
  const pre = eps.filter((k) => k === 'preview').length,
    frame = eps.length - pre;
  if (pre) out.push(T('{n} 张 EPS 图像仅显示预览', { n: pre }));
  if (frame) out.push(T('{n} 张 EPS 图像仅显示占位框', { n: frame }));
  const miss = near.missing || [];
  if (miss.length) out.push(T('当前字体缺失字符：{chars}', { chars: miss.join(' ') }));
  return out;
}
function drawValid(n, out) {
  if (n != null) pageCount = n;
  valid.classList.toggle('bad', !!problem);
  // a warning that names a line takes the caret there on a click, like a problem does: the line shows it can be clicked
  valid.classList.toggle('go', !problem && opened && !isBib(project.main) && warns.some((w) => w.line));
  if (problem) {
    sayIn(countEl, '');
    sayIn(moreEl, sayProblem(problem));
    return;
  }
  const w = shadow.querySelector('.pages');
  if (w) w.classList.remove('stale');
  if (!opened || isBib(project.main)) {
    sayIn(countEl, '');
    sayIn(moreEl, '');
    return;
  }
  const count = T('{n} 字 · 共 {pages} 页', { n: num(words), pages: pageCount });
  const more = [...sayNear(), ...sayWarn(), ...(setBy ? [T('由本机 {name} 排版', { name: setBy })] : [])];
  sayIn(countEl, count);
  sayIn(moreEl, more.length ? ' · ' + more.join(' · ') : '');
}
// a changed sentence fades in; one that keeps changing (the count while typing) doesn't flicker each time
function sayIn(node, text) {
  if (node.textContent === text) return;
  node.textContent = text;
  if (!reduce && text && performance.now() - (node.said || 0) > 200)
    node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 240, easing: EASE });
  node.said = performance.now();
}
// where a sentence is about: in a project of several files it names the file, by its own name
// TeX's own words for a stop no message here names, its first sentence: something to search for, or to send along
function texSays(raw) {
  let t = String(raw || '')
    .split('\n')[0]
    .replace(/^!\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();
  const end = t.search(/\.\s/);
  if (end > 0) t = t.slice(0, end);
  t = t.replace(/[.:;]$/, '');
  if (t.length > 120) t = t.slice(0, 119) + '…';
  return t ? ' ' + t : '';
}
function whereOf(p) {
  const f = p.file && project.files.filter((x) => !isBib(x)).length > 1 ? p.file.split('/').pop() : '';
  return !p.line
    ? ''
    : f
      ? T('{file} 第 {line} 行：', { file: f, line: p.line })
      : T('第 {line} 行：', { line: p.line });
}
// ---------- what TeX warned of: the pages came out, but something on them isn't what was meant ----------
// A reference or citation it couldn't find is written as ?? on the page and is easily missed. Each is found where it
// is written; the status line says the one on the caret's line, or the first, and a click goes to it (and from it,
// to the next).
let warns = [];
const REF_RE = {
  ref: /\\(?:eq|c|C|auto|page)?ref\{([^}]*)\}/g,
  cite: /\\cite[pt]?\*?(?:\[[^\]]*\])*\{([^}]*)\}/g,
  twice: /\\label\{([^}]*)\}/g,
};
function placeWarnings(list) {
  const out = [];
  for (const w of list) {
    if (w.kind === 'wide') {
      out.push(w);
      continue;
    }
    let n = 0;
    for (const f of textFiles())
      textOf(f)
        .split('\n')
        .forEach((l, i) => {
          for (const m of l.matchAll(REF_RE[w.kind])) {
            if (
              !m[1]
                .split(',')
                .map((x) => x.trim())
                .includes(w.key)
            )
              continue;
            // a label set twice is pointed out where it is set the second time
            if (++n === 2 || w.kind !== 'twice') out.push({ ...w, file: f, line: i + 1 });
          }
        });
  }
  const at = (w) => {
    const own = lineAt.get(w.file);
    return (own && own[w.line]) || 1e9;
  };
  return out.sort((a, b) => at(a) - at(b));
}
function warnAt() {
  if (!warns.length || !opened) return -1;
  const here = view.state.doc.lineAt(view.state.selection.main.head).number,
    i = warns.findIndex((w) => w.file === fileName && w.line === here);
  return i < 0 ? 0 : i;
}
function sayWarn() {
  const i = warnAt();
  if (i < 0) return [];
  const w = warns[i],
    key = w.key;
  const say_ = {
    ref: () => T('未找到标签 {key}。', { key }),
    cite: () => T('未找到文献 {key}。', { key }),
    twice: () => T('标签 {key} 重复定义。', { key }),
    wide: () =>
      T('段落超出页边距 {mm} 毫米。', {
        mm: num(w.pt * 0.3515, { minimumFractionDigits: 1, maximumFractionDigits: 1 }),
      }),
  }[w.kind]();
  return [whereOf(w) + say_ + (warns.length > 1 ? ` ${i + 1}/${warns.length}` : '')];
}
function sayProblem(p) {
  const at = whereOf(p);
  const words = {
    unknownGuess: () => T('未定义命令 \\{cmd}，是否应为 \\{guess}？', { cmd: p.cmd, guess: p.guess }),
    unknown: () => T('未定义命令 \\{cmd}。', { cmd: p.cmd }),
    braces: () => T('大括号未闭合。'),
    dollar: () => T('公式未闭合，缺少 $。'),
    env: () => T('\\begin{{env}} 缺少对应的 \\end。', { env: p.env }),
    other: () => (p.line ? T('此行无法排版。') : T('文档无法排版。')) + texSays(p.raw),
    nobegin: () => T('需置于 \\begin{document} 之后。'),
    missing: () => T('未找到 {name}。', { name: p.name }),
    font: () => T('未安装字体 {font}。', { font: p.font }),
    svg: () => T('SVG 图像需先转为 PDF。'),
    'typ-unknown': () => T('未识别的 {name}。', { name: p.name }),
    'typ-other': () => p.text,
    offline: () =>
      store.get('dotany-offline') === 'on'
        ? T('内网模式已开启，缺少宏包 {pkg}；关闭内网模式后将自动下载。', { pkg: p.pkg })
        : T('网络不可用，缺少宏包 {pkg}；联网后将自动下载。', { pkg: p.pkg }),
    uninstalled: () =>
      T('本机 TeX 缺少 {pkg}。请用 {tool} 安装，或在设置中关闭「使用本机已安装的 TeX 与 Typst」。', {
        pkg: p.pkg,
        tool: p.tool,
      }),
    needs: () => T('{cmd} 依赖宏包 {pkg}，点击添加。', { cmd: p.cmd, pkg: p.pkg }),
  };
  return at + (words[p.key] || words.other)();
}
valid.addEventListener('mousedown', (e) => e.preventDefault());
valid.addEventListener('click', () => {
  if (problem) {
    if (problem.key === 'needs') {
      sound();
      if (needPackage(problem.pkg)) say(T('已添加宏包 {pkg}。', { pkg: problem.pkg }));
      return;
    }
    if (problem.line) {
      sound();
      goTo(problem.file, problem.line);
    }
    return;
  }
  const i = warnAt();
  if (i < 0) return;
  // on the line it names already: on to the next one
  const here =
    warns[i].file === fileName && warns[i].line === view.state.doc.lineAt(view.state.selection.main.head).number;
  const w = here ? warns[(i + 1) % warns.length] : warns[i];
  if (w.line) {
    sound();
    goTo(w.file, w.line);
  }
});
function goTo(f, n) {
  if (f && f !== fileName) switchTo(f);
  goLine(n);
}
function goLine(n) {
  const l = view.state.doc.line(Math.max(1, Math.min(n, view.state.doc.lines)));
  view.dispatch({
    selection: { anchor: l.from + (l.text.length - l.text.trimStart().length) },
    effects: EditorView.scrollIntoView(l.from, { y: 'center' }),
  });
  view.focus();
}

// ---------- the page and the source point at each other ----------
// a click on the page puts the caret on the line it came from
shadow.addEventListener('click', (e) => {
  if (engine) {
    const p = onSheet(e),
      hit = p && sheetLine(sync, p.n, p.x, p.y, own);
    if (hit) {
      sound();
      goTo(hit.file, beginOf(hit.file, hit.line));
    }
    return;
  }
  const at = e.composedPath().find((n) => n instanceof Element && (n.dataset.l || n.classList.contains('pg')));
  let line = at && at.dataset && at.dataset.l ? +at.dataset.l : 0;
  if (!line) {
    // the nearest mark before the letter that was clicked: a paragraph holds a mark at the start of each of its
    // source lines, so the paragraph itself is too coarse; the letter under the pointer says which line it is
    const hit =
      document.caretPositionFromPoint
      && document.caretPositionFromPoint(e.clientX, e.clientY, { shadowRoots: [shadow] });
    const target = hit && hit.offsetNode && shadow.contains(hit.offsetNode) ? hit.offsetNode : e.composedPath()[0];
    const marks = [...shadow.querySelectorAll('.sl, [data-l]')];
    for (const m of marks) {
      if (m === target || m.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING || m.contains(target))
        line = +m.dataset.l;
      else break;
    }
  }
  const w = line && lineFrom[line - 1];
  if (w) {
    sound();
    goTo(w.file, w.line);
  }
});
// the caret on a line brings its place on the page into sight
let followT = 0;
function followCaret() {
  if (!viewOn) return;
  clearTimeout(followT);
  followT = setTimeout(() => {
    // the caret's line in this file, as a line of the whole document
    if (engine) {
      followSheet();
      return;
    }
    const own = lineAt.get(fileName),
      n = own && own[view.state.doc.lineAt(view.state.selection.main.head).number];
    if (!n) return;
    let best = null,
      bl = 0;
    for (const m of shadow.querySelectorAll('.sl, [data-l]')) {
      const l = +m.dataset.l;
      if (l <= n && l >= bl) {
        best = m;
        bl = l;
      }
    }
    if (!best) return;
    const block = best.closest('.katex-display, p, h1, h2, h3, h4, h5, h6, li, .title, .tx-ref') || best.parentElement;
    const r = block.getBoundingClientRect(),
      pr = pane.getBoundingClientRect();
    if (r.top < pr.top + 24 || r.bottom > pr.bottom - 24)
      paper.scrollTo({ top: paper.scrollTop + r.top - pr.top - pr.height / 3, behavior: reduce ? 'auto' : 'smooth' });
    if (bl === n && !reduce) {
      block.classList.remove('flash');
      void block.offsetWidth;
      block.classList.add('flash');
    }
  }, 260);
}

// the caret's line on the sheets: brought into sight, and lit for a moment where it is that very line
// the lines a displayed formula spans in `file`, when `line` is one of them
function displayOf(file, line) {
  const text = textOf(file);
  for (const m of text.matchAll(DISPLAY_ENV)) {
    const a = text.slice(0, m.index).split('\n').length,
      b = a + m[0].split('\n').length - 1;
    if (line >= a && line <= b) return { a, b, tex: m[0] };
  }
  return null;
}
function followSheet() {
  if (!sync) return;
  // TeX files a displayed formula under its \end line; its \begin line under the end of the paragraph before it
  const at = view.state.doc.lineAt(view.state.selection.main.head).number,
    d = displayOf(fileName, at);
  const p = d ? { ...placeOf(sync, fileName, d.b), exact: true } : placeOf(sync, fileName, at);
  if (d && p.n == null) return;
  const pg = p && shadow.querySelectorAll('.pg')[p.n];
  if (!pg) return;
  const pad = 2,
    hl = el('div', 'hl'),
    W = +pg.dataset.w,
    H = +pg.dataset.h;
  Object.assign(hl.style, {
    left: ((p.x - pad) / W) * 100 + '%',
    top: ((p.y - pad) / H) * 100 + '%',
    width: ((p.w + 2 * pad) / W) * 100 + '%',
    height: ((p.h + 2 * pad) / H) * 100 + '%',
  });
  shadow.querySelectorAll('.hl').forEach((h) => h.remove());
  pg.appendChild(hl);
  const r = hl.getBoundingClientRect(),
    pr = pane.getBoundingClientRect();
  if (r.top < pr.top + 24 || r.bottom > pr.bottom - 24)
    paper.scrollTo({ top: paper.scrollTop + r.top - pr.top - pr.height / 3, behavior: reduce ? 'auto' : 'smooth' });
  if (p.exact && !reduce) hl.classList.add('flash');
}
const langOf = (f) => (isBib(f) ? 'BibTeX' : isTyp(f) ? 'Typst' : 'LaTeX');
// a bibliography opened on its own sets no pages: the page view and its button go, and come back with the next paper
let viewBeforeBib = null;
function showPagesFor(main) {
  const bib = isBib(main);
  pageBtn.hidden = bib;
  if (bib && viewBeforeBib === null) {
    viewBeforeBib = viewOn;
    if (viewOn) toggleView();
  } else if (!bib && viewBeforeBib !== null) {
    if (viewBeforeBib && !viewOn) toggleView();
    viewBeforeBib = null;
  }
}
function toggleView() {
  viewOn = !viewOn;
  root.classList.toggle('view-on', viewOn);
  pageBtn.setAttribute('aria-pressed', String(viewOn));
  setTimeout(fitPages_, 440);
}
pageBtn.addEventListener('click', () => {
  sound();
  toggleView();
  view.focus();
});
addEventListener('resize', fitPages_);
pane.addEventListener('transitionend', fitPages_);

// the pages follow their column every frame while it eases to a new width
new ResizeObserver(fitPages_).observe(pane);

// ---------- one file of the project at a time in the editor; each keeps its caret and history ----------
// the file that was showing leaves and the next arrives along the outline, down for a file below the one that was
// open, up for one above it. The new file starts only once the old one is gone: a pane full of text on top of
// another reads as one washed-out page while both are half there
let ghost = null;
function switchTo(f) {
  if (f === fileName || !states.has(f)) return;
  const dir = project.files.indexOf(f) > project.files.indexOf(fileName) ? 1 : -1;
  if (!reduce) {
    if (ghost) ghost.remove();
    // a still picture of the old file, left where it was while the editor takes the new one
    const g = host.cloneNode(true),
      from = host.querySelector('.cm-scroller'),
      to = g.querySelector('.cm-scroller');
    g.setAttribute('aria-hidden', 'true');
    g.style.pointerEvents = 'none';
    host.after(g);
    if (from && to) {
      to.scrollTop = from.scrollTop;
      to.scrollLeft = from.scrollLeft;
    }
    ghost = g;
    const out = g.animate(
      [
        { opacity: 1, transform: 'none' },
        { opacity: 0, transform: 'translateY(' + -10 * dir + 'px)' },
      ],
      { duration: 140, easing: EASE, fill: 'forwards' }
    );
    out.onfinish = out.oncancel = () => {
      g.remove();
      if (ghost === g) ghost = null;
    };
  }
  states.set(fileName, view.state);
  fileName = f;
  view.setState(states.get(f));
  langEl.textContent = langOf(f);
  showEnc(f);
  view.dispatch({ effects: wrapPart.reconfigure(wrapOn ? EditorView.lineWrapping : []) });
  shell.named({ name: f });
  syncPos();
  markTree();
  syncBar();
  if (!reduce)
    host.animate(
      [
        { opacity: 0, transform: 'translateY(' + 14 * dir + 'px)' },
        { opacity: 1, transform: 'none' },
      ],
      { duration: 240, delay: 140, easing: EASE, fill: 'backwards' }
    );
}

// ---------- the outline: DotAny Text's, listing the project's files and the sections in each ----------
let treeRows = [],
  treeT = 0,
  treeKnown = null;
const treeSoon = () => {
  clearTimeout(treeT);
  treeT = setTimeout(drawTree, 300);
};
function drawTree() {
  if (!opened || !treeOn) return;
  const doc = assembleDoc(),
    heads = headingsOf(doc, isTyp(project.main)),
    top = heads.length ? Math.min(...heads.map((h) => h.lv)) : 0;
  // the files in the order they are read, then the ones that are only beside them
  const order = [...new Set(doc.from.map((w) => w.file))];
  project.files.forEach((f) => {
    if (!order.includes(f)) order.push(f);
  });
  const several = project.files.length + [...assets.keys()].filter(isPicture).length > 1,
    scroll = treeList.scrollTop;
  treeList.textContent = '';
  treeRows = [];
  // a row that wasn't there the last time (a new section, a picture pasted in) fades in
  const known = treeKnown,
    seen = new Set();
  const row = (depth, key, val, file, line) => {
    const b = el('button', 'ct-row');
    b.type = 'button';
    const id = file + '\n' + key;
    seen.add(id);
    if (known && !known.has(id) && !reduce)
      b.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 240, easing: EASE });
    b.style.paddingLeft = 8 + depth * 13 + 'px';
    b.append(el('span', 'ct-k', key), el('span', 'ct-v', val));
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', () => {
      sound();
      if (line) goTo(file, line);
      else {
        switchTo(file);
        view.focus();
      }
    });
    // a file row's own menu: a new chapter, the file made the one that is set, renamed or deleted
    b.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      outlineMenu(e, !line && file === key && project.files.includes(file) ? file : null);
    });
    treeList.appendChild(b);
    treeRows.push({ b, file, line });
  };
  for (const f of order) {
    const entries = isBib(f) ? readBib(textOf(f)).length : 0;
    if (several)
      row(
        0,
        f,
        isBib(f) ? T('{n} 条', { n: entries }) : f === project.main && project.files.length > 1 ? T('主文件') : '',
        f,
        0
      );
    heads
      .filter((h) => h.file === f)
      .forEach((h) => row((several ? 1 : 0) + h.lv - top, h.title, h.num || '', f, h.line));
  }
  // a picture leads to where it is put in
  for (const name of assets.keys()) {
    if (!isPicture(name)) continue;
    let at = null;
    for (const f of textFiles()) {
      const i = textOf(f)
        .split('\n')
        .findIndex((l) => l.includes(name));
      if (i >= 0) {
        at = { f, line: i + 1 };
        break;
      }
    }
    row(0, name, T('图片'), at ? at.f : fileName, at ? at.line : 0);
  }
  treeList.scrollTop = scroll;
  treeKnown = seen;
  markTree();
}
function canBeMain(f) {
  if (isTyp(f)) return true;
  if (!/\.(tex|ltx)$/i.test(f)) return false;
  const body = textOf(f).replace(/(^|[^\\])%.*$/gm, '$1');
  return (
    /\\documentclass/.test(body)
    && /\\begin\{document\}/.test(body)
    && !/\\documentclass(\[[^\]]*\])?\{(standalone|subfiles)\}/.test(body)
  );
}
function setMain(f) {
  project.main = f;
  say(T('已设为主文件。'));
  drawTree();
  setNow();
}
// ---------- the outline's files: a new chapter, a file renamed or deleted, the lines that name it kept right ----------
const newChapterLabel = () => (isTyp(project.main) || chapterly(textOf(project.main)) ? '新建一章' : '新建一节');
function outlineMenu(e, file) {
  if (!opened || isBib(project.main)) return;
  closePop();
  const items = [{ value: 'new', label: newChapterLabel() }];
  if (file && file !== project.main && canBeMain(file)) items.push({ value: 'main', label: '设为主文件' });
  if (file && !isBib(file))
    items.push(
      { sep: true },
      { value: 'rename', label: '重命名…' },
      ...(file !== project.main ? [{ value: 'delete', label: '删除…' }] : [])
    );
  menuAt(e, items, (v) => {
    if (v === 'new') newChapter();
    else if (v === 'main') setMain(file);
    else if (v === 'rename') renameRow(file);
    else if (v === 'delete') askDelete(file);
  });
}
treeList.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  outlineMenu(e, null);
});
// a file of the project's that the editor hasn't shown yet
function addFile(name, text) {
  project.files.push(name);
  savedText.set(name, null);
  states.set(name, EditorState.create({ doc: text, extensions: editorExtensions(name) }));
}
// a new chapter (a new section in a document without chapters): its file beside the others, pulled in after the last
function newChapter() {
  const main = project.main,
    typ = isTyp(main),
    chap = typ || chapterly(textOf(main));
  const name = chapterName(project.files, typ, chap),
    text = chapterText(typ, chap);
  addFile(name, text);
  // \include and \input name a file from the main file's folder; Typst's #include from the file it is in
  const base = main.includes('/') ? main.slice(0, main.lastIndexOf('/') + 1) : '';
  editFile(main, pullIn(textOf(main), name.startsWith(base) ? name.slice(base.length) : name, typ, chap));
  if (!treeOn) setTree(true);
  else drawTree();
  switchTo(name);
  view.dispatch({ selection: { anchor: typ ? 2 : text.indexOf('{') + 1 } });
  view.focus();
  noteDirty();
  soon();
  say(T('已新建 {name}，并在 {main} 中引入。', { name, main }));
}
// renaming: the row becomes a field with the name in it, Enter keeps it
function renameRow(file) {
  const r = treeRows.find((x) => x.file === file && !x.line);
  if (!r) return;
  const folder = file.includes('/') ? file.slice(0, file.lastIndexOf('/') + 1) : '',
    old = file.slice(folder.length);
  const box = el('div', 'ct-row edit'),
    input = el('input', 'ct-name');
  box.style.paddingLeft = r.b.style.paddingLeft;
  input.type = 'text';
  input.value = old;
  input.spellcheck = false;
  input.setAttribute('aria-label', T('重命名'));
  box.appendChild(input);
  r.b.replaceWith(box);
  inkfall(input);
  input.focus();
  input.setSelectionRange(0, old.replace(/\.[^.]+$/, '').length);
  let done = false;
  const finish = (keep) => {
    if (done) return;
    done = true;
    let v = input.value.trim();
    const ext = /\.[^.]+$/.exec(old)[0];
    if (v && !/\.[A-Za-z]+$/.test(v)) v += ext;
    const bad =
      !v || /[\\/:*?"<>|]/.test(v)
        ? v
          ? '文件名不能包含以下字符：\\ / : * ? " < > |'
          : '文件名不能为空。'
        : project.files.includes(folder + v) && v !== old
          ? '已存在同名文件。'
          : '';
    if (keep && v !== old && !bad) renameFile(file, folder + v);
    else {
      if (keep && bad) say(T(bad));
      drawTree();
    }
    view.focus();
  };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      finish(true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      finish(false);
    }
  });
  input.addEventListener('blur', () => finish(true));
}
function renameFile(from, to) {
  const state = from === fileName ? view.state : states.get(from);
  project.files[project.files.indexOf(from)] = to;
  states.delete(from);
  states.set(to, state);
  savedText.delete(from);
  savedText.set(to, null);
  moveEnc(from, to);
  // the next save renames the file on disk; a file renamed twice is renamed once, from its name there
  const was = renames.find((x) => x[1] === from);
  if (was) was[1] = to;
  else renames.push([from, to]);
  if (project.main === from) project.main = to;
  if (fileName === from) {
    fileName = to;
    shell.named({ name: to });
  }
  // every line that names the file names it by its new name
  const mainBase = project.main.includes('/') ? project.main.slice(0, project.main.lastIndexOf('/') + 1) : '';
  for (const f of textFiles()) {
    const base = isTyp(f) ? (f.includes('/') ? f.slice(0, f.lastIndexOf('/') + 1) : '') : mainBase;
    const ch = renamed(textOf(f), from, to, isTyp(f), base);
    if (ch.length) editFile(f, ch);
  }
  noteDirty();
  drawTree();
  soon();
}
// deleting asks first (the prompt is made with the rest of the window's, further down)
function askDelete(file) {
  askIt(T('是否删除「{name}」？对应的引用行也将一并移除。', { name: file.split('/').pop() }), () => deleteFile(file));
}
function deleteFile(file) {
  const mainBase = project.main.includes('/') ? project.main.slice(0, project.main.lastIndexOf('/') + 1) : '';
  for (const f of textFiles()) {
    if (f === file) continue;
    const base = isTyp(f) ? (f.includes('/') ? f.slice(0, f.lastIndexOf('/') + 1) : '') : mainBase;
    const ch = dropped(textOf(f), file, isTyp(f), base);
    if (ch.length) editFile(f, ch);
  }
  if (fileName === file) switchTo(project.main);
  project.files.splice(project.files.indexOf(file), 1);
  states.delete(file);
  savedText.delete(file);
  // the next save puts it away, under the name it has on disk
  const was = renames.find((x) => x[1] === file);
  if (was) {
    renames.splice(renames.indexOf(was), 1);
    removed.push(was[0]);
  } else removed.push(file);
  noteDirty();
  drawTree();
  soon();
  say(T('已删除 {name}。', { name: file }));
}
function markTree() {
  if (!treeOn || !opened) return;
  const n = view.state.doc.lineAt(view.state.selection.main.head).number;
  let best = null;
  for (const r of treeRows) if (r.file === fileName && (r.line ? r.line <= n : !best)) best = r;
  treeRows.forEach((r) => r.b.classList.toggle('on', r === best));
  if (best) {
    const box = treeList.getBoundingClientRect(),
      b = best.b.getBoundingClientRect();
    if (b.top < box.top || b.bottom > box.bottom) treeList.scrollTop += b.top - box.top - box.height / 2;
  }
}
function setTree(on) {
  treeOn = on;
  treeKnown = null;
  root.classList.toggle('tree-on', on);
  treeBtn.setAttribute('aria-pressed', String(on));
  if (on) drawTree();
}
treeBtn.addEventListener('click', () => {
  sound();
  setTree(!treeOn);
  view.focus();
});

// ---------- a formula on the page, copied for Word ----------
// Word reads MathML on the clipboard as an equation of its own, which stays editable there
const MATHML = 'http://www.w3.org/1998/Math/MathML';
function wordMath(k) {
  const src = k.querySelector('math');
  if (!src) return '';
  const m = src.cloneNode(true);
  m.querySelectorAll('annotation').forEach((a) => a.remove());
  m.querySelectorAll('semantics').forEach((s) => s.replaceWith(...s.childNodes));
  // the number beside a displayed formula stays on the page: Word numbers its own equations
  m.querySelectorAll('mlabeledtr').forEach((r) => {
    const tr = document.createElementNS(MATHML, 'mtr');
    [...r.children].slice(1).forEach((c) => tr.appendChild(c));
    r.replaceWith(tr);
  });
  // KaTeX sets a numbered formula as a full-width row: blank cells around the formula, then the number;
  // only the formula's own cell is kept
  m.querySelectorAll('mtable[width="100%"] > mtr').forEach((r) => {
    const c = [...r.children];
    if (c.length >= 3 && !c[0].textContent.trim())
      c.forEach((d, i) => {
        if (i !== 1) d.remove();
      });
  });
  // a formula of one line is lifted out of the alignment it was set in, so Word doesn't read it as a table
  let n = m;
  while (n.children.length === 1 && n.firstElementChild.localName === 'mrow') n = n.firstElementChild;
  const t_ = n.children.length === 1 && n.firstElementChild.localName === 'mtable' ? n.firstElementChild : null;
  if (t_ && t_.children.length === 1) {
    const r = document.createElementNS(MATHML, 'mrow');
    [...t_.firstElementChild.children].forEach((d) => r.append(...d.childNodes));
    t_.replaceWith(r);
  }
  // aligned lines (align, aligned) come as a table of right and left cells, which Word would set as a wide matrix;
  // one cell per line with a mark where the cells met gives Word's own aligned lines
  m.querySelectorAll('mtable[columnalign^="right left"]').forEach((t) => {
    [...t.attributes].forEach((a) => t.removeAttribute(a.name));
    [...t.children].forEach((r) => {
      const cells = [...r.children],
        one = document.createElementNS(MATHML, 'mtd');
      cells.forEach((d, i) => {
        if (i === 1) one.appendChild(document.createElementNS(MATHML, 'malignmark'));
        one.append(...d.childNodes);
      });
      r.replaceChildren(one);
    });
  });
  // \left( … \right) comes as a row with its brackets at both ends; Word only grows brackets written as mfenced
  m.querySelectorAll('mrow').forEach((r) => {
    const a = r.firstElementChild,
      z = r.lastElementChild;
    if (
      !a
      || a === z
      || a.localName !== 'mo'
      || z.localName !== 'mo'
      || a.getAttribute('fence') !== 'true'
      || z.getAttribute('fence') !== 'true'
    )
      return;
    const f = document.createElementNS(MATHML, 'mfenced'),
      body = document.createElementNS(MATHML, 'mrow');
    f.setAttribute('open', a.textContent);
    f.setAttribute('close', z.textContent);
    a.remove();
    z.remove();
    body.append(...r.childNodes);
    f.appendChild(body);
    r.replaceWith(f);
  });
  if (k.closest('.katex-display')) m.setAttribute('display', 'block');
  return new XMLSerializer().serializeToString(m);
}
// the formula as it was written, without what the preview added to number and align it
function texOf(k) {
  const a = k.querySelector('annotation');
  let s = a ? a.textContent : '';
  s = s.replace(/\\tag\{[^}]*\}/g, '').replace(/\\thickspace\s?/g, '\\;');
  if (!/\\\\/.test(s)) s = s.replace(/^\s*\\begin\{aligned\}([\s\S]*)\\end\{aligned\}\s*$/, '$1');
  return s.trim();
}
function copyMath(k, how) {
  const text = how === 'word' ? wordMath(k) : texOf(k);
  if (!text) return;
  navigator.clipboard.writeText(text).then(
    () => say(how === 'word' ? T('已复制，可粘贴至 Word。') : T('已复制 LaTeX 公式。')),
    () => {}
  );
}
// on the engine's sheets a formula is found in the source, by the line SyncTeX gives, and set once more by KaTeX for
// its MathML: the PDF holds only the drawing
const DISPLAY_ENV = /\\begin\{(equation|align|gather|multline|eqnarray)(\*?)\}[\s\S]*?\\end\{\1\2\}|\\\[[\s\S]*?\\\]/g;
function formulaAt(p) {
  const hit = sheetLine(sync, p.n, p.x, p.y, own);
  if (!hit) return null;
  const text = textOf(hit.file),
    d = displayOf(hit.file, beginOf(hit.file, hit.line));
  if (d) return d.tex.replace(/\\label\{[^}]*\}/g, '');
  const row = text.split('\n')[hit.line - 1] || '',
    inline = [...row.matchAll(/(?<!\\)\$([^$]+)\$/g)].map((m) => m[1]);
  if (!inline.length) return null;
  // each formula on the line begins and ends with a mark; the marks before the pointer say which formula it is
  const marks = mathOn(sync, p.n, hit.file, hit.line).sort((a, b) => a.y - b.y || a.x - b.x);
  const k = marks.filter((m) => m.y < p.y - 4 || (Math.abs(m.y - p.y) <= 12 && m.x <= p.x)).length;
  return '$' + inline[Math.min(inline.length - 1, Math.floor(Math.max(0, k - 1) / 2))] + '$';
}
function katexOf(tex) {
  try {
    const out = typeset('\\documentclass{article}\\begin{document}\n' + tex + '\n\\end{document}', '');
    const box = el('div');
    box.appendChild(out.frag);
    return box.querySelector('.katex');
  } catch {
    return null;
  }
}
shadow.addEventListener('contextmenu', (e) => {
  const p = engine ? onSheet(e) : null,
    f = p && formulaAt(p);
  const k = engine
    ? f && katexOf(f)
    : e.composedPath().find((n) => n instanceof Element && n.classList.contains('katex'));
  if (!k) return;
  e.preventDefault();
  closePop();
  // the family's menu, opened where the pointer is, as DotAny Sheets opens it on a row
  menuAt(
    e,
    [
      { value: 'word', label: '复制为 Word 公式' },
      { value: 'tex', label: '复制 LaTeX 公式' },
    ],
    (v) => copyMath(k, v)
  );
});

// ---------- a work found by its DOI ----------
// Only when asked: the one choice the \\cite{ list offers for a DOI. The DOI is all that leaves the computer. The
// entry goes into the project's .bib (a new one, named as \\bibliography asks, if there is none), and the DOI in
// \\cite{ becomes its key. The program asks doi.org (the window can't reach the network itself): lookUpDoi(doi) answers
// { ok, bibtex } or { ok: false, why: 'offline' | 'offline-mode' | 'missing' } ('offline-mode': the family's offline
// mode is on, nothing was asked).
const lookUpDoi = be.lookUpDoi;
async function fetchWork(doi, from, to) {
  const typed = view.state.sliceDoc(from, to),
    inFile = fileName;
  say(T('正在查询…'));
  let r;
  try {
    r = await lookUpDoi(doi);
  } catch {
    r = { ok: false, why: 'offline' };
  }
  const got = r.ok && readBib(r.bibtex)[0];
  if (!got) {
    say(
      r.why === 'offline'
        ? T('网络不可用，无法查询文献。')
        : r.why === 'offline-mode'
          ? T('内网模式已开启；无法查询文献。')
          : T('未找到该 DOI。')
    );
    return;
  }
  putWork(got, typed, from, inFile, {
    same: bibEntries.find((e) => String(e.fields.doi || '').toLowerCase() === doi.toLowerCase()),
  });
}
// A work picked from the Zotero library in the citation list: Zotero's own BibTeX export of it, written into the .bib
// as a work found by its DOI is, under the key the list showed
async function fromZotero(w, want, from, to) {
  const typed = view.state.sliceDoc(from, to),
    inFile = fileName;
  const got = readBib((await be.zoteroBibtex(w.key).catch(() => null)) || '')[0];
  if (!got) {
    say(T('Zotero 无法导出该条文献。'));
    return;
  }
  if (w.doi && !got.fields.doi) got.fields.doi = w.doi;
  putWork(got, typed, from, inFile, { same: inBib(w), wantKey: want });
}
// A work found (by its DOI, or in Zotero) goes into the project's .bib, and what was typed for it in the citation
// becomes its key. `same` is the entry the .bib already has for it; `wantKey` the key it should have when that is free.
function putWork(got, typed, from, inFile, { same, wantKey }) {
  let bib = project.files.find(isBib),
    key;
  if (same) key = same.key;
  else {
    const made = entryOf(got, new Set(bibEntries.map((e) => e.key)), wantKey);
    key = made.key;
    if (!bib) {
      // the entries the page was citing from come along, so what was cited before stays found
      const want =
        /\\(?:bibliography|addbibresource)\{([^},]+)/.exec(assembleDoc().text)
        || /#bibliography\(\s*"([^"]+)"/.exec(assembleDoc().text);
      bib = want ? want[1].trim().replace(/\.bib$/, '') + '.bib' : 'refs.bib';
      project.files.push(bib);
      savedText.set(bib, null);
      states.set(
        bib,
        EditorState.create({ doc: want ? bibLoaded.trimEnd() + '\n' : '', extensions: editorExtensions(bib) })
      );
    }
    const end = textOf(bib).length;
    editFile(bib, { from: end, insert: (end ? '\n' : '') + made.text });
    bibEntries = readBib(textOf(bib));
  }
  const listed = withReferences(bib);
  if (fileName === inFile) {
    // where it was typed, unless the text moved while the work was being fetched: then its nearest writing before
    const doc = view.state.doc.toString(),
      at = doc.startsWith(typed, from) ? from : doc.lastIndexOf(typed, from);
    if (at >= 0 && at > from - 400)
      view.dispatch({
        changes: { from: at, to: at + typed.length, insert: key },
        selection: { anchor: at + key.length },
        effects: settle.of(null),
      });
  }
  noteDirty();
  drawTree();
  soon();
  say(
    (same ? T('{bib} 中已存在：{key}', { bib, key }) : T('已添加至 {bib}：{key}', { bib, key }))
      + (listed ? T('，参考文献附于文末。') : '')
  );
}
// ---------- saving: the project in its folder, or a copy of it in Word or as the finished PDF ----------
// A project is one document, so saving writes every file in it that has changed, and renames and puts away what was
// renamed and deleted in the outline since the last save (a deleted file goes to the Recycle Bin).
function changesSince() {
  const files = project.files.filter((f) => textOf(f) !== savedText.get(f)).map((f) => ({ name: f, text: textOf(f) }));
  return { files, renamed: renames.filter(([a]) => onDisk.has(a)), removed: removed.filter((f) => onDisk.has(f)) };
}
// what the project is once it is on disk as it is now
function wroteAll(names) {
  for (const f of project.files) savedText.set(f, textOf(f));
  for (const [a, b] of renames) if (onDisk.delete(a)) onDisk.add(b);
  for (const f of removed) onDisk.delete(f);
  for (const f of names) onDisk.add(f);
  renames = [];
  removed = [];
  unsavedAssets.clear();
  watchBibs();
}
// ---------- a .bib written by another program ----------
// Zotero's Better BibTeX can keep a .bib in the paper's folder up to date as the library changes. The project's .bib
// files on disk are watched; one written from outside is taken in when it has no unsaved changes here (those win, and
// the next save writes them), so the citation list and the reference list follow the library.
function watchBibs() {
  if (project) be.watchBibs(project.files.filter((f) => isBib(f) && onDisk.has(f))).catch(() => {});
}
be.onBibChanged(async ({ name }) => {
  if (!project || !project.files.includes(name) || !onDisk.has(name)) return;
  const disk = await be.bibText(name).catch(() => null);
  if (disk == null || !project.files.includes(name)) return;
  const now = textOf(name);
  // this window's own save, or the same text written again
  if (disk === now) {
    savedText.set(name, disk);
    noteDirty();
    return;
  }
  if (now !== savedText.get(name)) return;
  // only the part that changed is replaced, so the caret and the scroll stay where they were in a .bib being read
  let a = 0,
    b = 0;
  while (a < now.length && a < disk.length && now[a] === disk[a]) a++;
  while (b < now.length - a && b < disk.length - a && now[now.length - 1 - b] === disk[disk.length - 1 - b]) b++;
  editFile(name, { from: a, to: now.length - b, insert: disk.slice(a, disk.length - b) });
  savedText.set(name, disk);
  if (name === project.files.find(isBib)) bibEntries = readBib(disk);
  zotero.found.clear();
  noteDirty();
  drawTree();
  soon();
});
// {Mod+S}: where the paper is; a new one that isn't anywhere yet goes through Save As
async function saveHere() {
  if (!opened) return false;
  if (!shell.doc || !shell.doc.path) {
    shell.openSaveAs();
    return false;
  }
  const ch = changesSince();
  if (!ch.files.length && !ch.renamed.length && !ch.removed.length && !unsavedAssets.size) {
    shell.setState('已保存');
    return true;
  }
  shell.setState('正在保存…');
  const r = await be.saveProject(null, ch);
  if (r.status !== 'saved') {
    shell.setState('');
    shell.saveFailed(r.kind);
    return false;
  }
  wroteAll(ch.files.map((f) => f.name));
  shell.savedInPlace();
  noteDirty();
  shell.setState('已保存');
  sound();
  return true;
}
// DotAny PDF beside this program: asked once; a saved PDF opens in it unless the switch is turned off
let pdfTool = false,
  openAfter = true;
be.pdfTool().then(
  (v) => {
    pdfTool = !!v;
  },
  () => {}
);
// Save As: the source with its main file at `path` and the rest beside it; Word and PDF are copies, the window stays
async function saveTo(path, key) {
  if (key === 'docx') return writeCopy(path, await wordBytes());
  if (key === 'pdf') {
    let r;
    try {
      r = await run(true);
    } catch {
      r = { status: 'noengine' };
    }
    if (r.status !== 'ok') {
      say(T('存在排版错误，请修正后再导出 PDF。'));
      return { status: 'failed', kind: 'other' };
    }
    const saved = await writeCopy(path, new Uint8Array(await be.typesetPdf(r.run)));
    if (saved.status === 'saved' && pdfTool && openAfter) be.openInPdf(saved.path || path).catch(() => {});
    return saved;
  }
  // the main file takes the new name; the files beside it keep theirs
  const main = path.replace(/^.*[\\/]/, '');
  const was = project.main,
    wasSaved = savedText.get(was);
  if (main !== was) renameMain(main);
  const files = project.files.map((f) => ({ name: f, text: textOf(f) }));
  const r = await be.saveProject(path, { files, renamed: [], removed: [] });
  if (r.status !== 'saved') {
    // nothing was written: the paper keeps its own name, so the next save still goes to its own file
    if (main !== was) {
      renameMain(was);
      savedText.set(was, wasSaved);
      noteDirty();
    }
    return r;
  }
  onDisk.clear();
  wroteAll(files.map((f) => f.name));
  noteDirty();
  // the window shows the file being written, which may be a chapter rather than the main file
  return { ...r, name: fileName };
}
async function writeCopy(path, bytes) {
  const r = await be.writeMade(path, bytes);
  return r.status === 'saved' ? { ...r, exported: true } : r;
}
// the main file under another name, as Save As writes it; nothing names the main file, so no line changes
// the file menu's rename, done on disk: the paper goes on under the new name, with nothing new to save
function mainRenamed(to) {
  const from = project.main,
    state = from === fileName ? view.state : states.get(from),
    saved = savedText.get(from);
  project.files[project.files.indexOf(from)] = to;
  states.delete(from);
  states.set(to, state);
  savedText.delete(from);
  savedText.set(to, saved);
  moveEnc(from, to);
  onDisk.delete(from);
  onDisk.add(to);
  project.main = to;
  if (fileName === from) fileName = to;
  drawTree();
}
function renameMain(to) {
  const from = project.main,
    state = from === fileName ? view.state : states.get(from);
  project.files[project.files.indexOf(from)] = to;
  states.delete(from);
  states.set(to, state);
  savedText.delete(from);
  savedText.set(to, null);
  moveEnc(from, to);
  project.main = to;
  if (fileName === from) {
    fileName = to;
    shell.named({ name: to });
  }
}
// Don't Save: what was written stays in the editor, but nothing counts as changed any more
function forgetChanges() {
  for (const f of project ? project.files : []) savedText.set(f, textOf(f));
  renames = [];
  removed = [];
  unsavedAssets.clear();
  shell.saveReady(false);
}

// ---------- a Word copy ----------
// The copy's look: the typeset pages' (the PDF's), or a Word template's, such as a school's thesis template. The
// template chosen stays for the window; its file is read again for each copy.
let useTemplate = false,
  wordTemplate = null;
function templateRow(box, again) {
  const row = el('div'),
    seg = el('div', 'seg'),
    pill = el('i', 'pl');
  seg.appendChild(pill);
  const place = () => {
    const on = btns.find((b) => b.getAttribute('aria-pressed') === 'true') || btns[0];
    pill.style.transform = `translateX(${on.offsetLeft}px)`;
    pill.style.width = on.offsetWidth + 'px';
  };
  const pick = (template) => {
    useTemplate = template;
    btns.forEach((b, i) => b.setAttribute('aria-pressed', String(i === (template ? 1 : 0))));
    place();
    again();
  };
  const btns = [
    ['pdf', '与 PDF 一致'],
    ['template', '使用 Word 模板'],
  ].map(([k, t], i) => {
    const b = el('button', 'sg', T(t));
    b.type = 'button';
    b.id = 'look-' + k;
    b.setAttribute('aria-pressed', String((i === 1) === (useTemplate && !!wordTemplate)));
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', async () => {
      sound();
      if (!i) return pick(false);
      // the template: one chosen now, or another in its place when one already is
      const path = await be.pickTemplate(T('Word 模板'));
      if (path) wordTemplate = { path, name: path.replace(/^.*[\\/]/, '') };
      pick(!!wordTemplate);
    });
    seg.appendChild(b);
    return b;
  });
  row.append(el('span', 'side-label', T('版式')), seg);
  box.appendChild(row);
  pill.style.transition = 'none';
  requestAnimationFrame(() => {
    place();
    void pill.offsetWidth;
    pill.style.transition = '';
  });
}
// the chosen template, read; null when there is none or its file is not a Word document any more
async function templateNow() {
  if (!useTemplate || !wordTemplate) return null;
  try {
    return await templateOf(new Uint8Array(await be.templateBytes(wordTemplate.path)));
  } catch {
    say(T('「{name}」并非有效的 Word 模板，已按 PDF 版式导出。', { name: wordTemplate.name }));
    return null;
  }
}
// The document's blocks from its LaTeX (latex2word.js), with TeX's own numbers and reference list from the engine's
// last run, each formula set once more by KaTeX and turned into Word's equations, the pictures as PNG or JPEG.
async function wordBytes() {
  say(T('正在生成 Word 文档…'));
  let noted = { aux: [], bbl: '' };
  try {
    if (engine) noted = await be.typesetNoted();
  } catch {
    /* the numbers are then counted here */
  }
  const doc = assembleDoc().text,
    texts = textFiles().map(textOf).join('\n');
  const dirs = [''];
  for (const m of texts.matchAll(/\\graphicspath\{((?:\{[^}]*\})+)\}/g))
    for (const d of m[1].matchAll(/\{([^}]*)\}/g)) dirs.push(d[1].replace(/^\.\//, ''));
  // every picture the document puts in, read before the blocks are made
  const pictures = new Map();
  for (const m of doc.matchAll(/\\includegraphics\*?(?:\[[^\]]*\])?\{([^}]+)\}/g)) {
    const name = m[1].trim();
    if (pictures.has(name)) continue;
    let found = null;
    for (const d of dirs)
      for (const ext of ['', '.pdf', '.png', '.jpg', '.jpeg'])
        if (!found && assets.has(d + name + ext)) found = d + name + ext;
    pictures.set(name, found ? await pictureFor(found).catch(() => null) : null);
  }
  // the typeset pages: their paper, and the text block and body size a class of its own sets. A copy asked for while
  // the first pages are still being set waits for them a little
  for (let i = 0; i < 120 && !shownPdf && engine && opened; i++) await new Promise((r) => setTimeout(r, 250));
  const contents = tocOf((noted && noted.aux) || []);
  const paper = shownPdf
    ? await pageLook(shownPdf, { sync, toc: contents, OPS: (await loadPdfjs()).OPS }).catch(() => null)
    : null;
  const blocks = toBlocks(doc, {
    paper,
    defs: texts,
    labels: labelsOf((noted && noted.aux) || []),
    toc: contents,
    bib: withText(bibOf((noted && noted.bbl) || ''), paper && paper.refs),
    math: (tex, display, number) => {
      const k = katexOf(display ? `\\[${tex}\\]` : `$${tex}$`),
        m = k && k.querySelector('math');
      if (m) return toOMML(m, { display, number });
      // what KaTeX can't set goes in as its LaTeX, for the writer to see and fix
      return `<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:r><m:rPr><m:nor/></m:rPr><m:t xml:space="preserve">${tex.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</m:t></m:r></m:oMath>`;
    },
    picture: (name, options, textWidth = TEXT_WIDTH) => {
      const p = pictures.get(name);
      if (!p) return null;
      // the width the document asks for, of the text block or in a length; otherwise the picture's own, at most the text's
      const w = /width\s*=\s*([\d.]*)\s*\\(linewidth|textwidth|columnwidth)/.exec(options),
        len = /width\s*=\s*([\d.]+)\s*(cm|mm|in|pt)/.exec(options);
      const per = { cm: 567, mm: 56.7, in: 1440, pt: 20 };
      let width = w ? (+w[1] || 1) * textWidth : len ? +len[1] * per[len[2]] : Math.min(textWidth, p.w * 15);
      width = Math.min(width, textWidth);
      return { bytes: p.bytes, ext: p.ext, width, height: (width * p.h) / p.w };
    },
  });
  const template = await templateNow();
  return writeDocx(template ? { ...blocks, template } : blocks);
}
// a reference list that came without its text (biblatex's) takes the text the pages set it in, as LaTeX
function withText(bib, refs) {
  if (!refs) return bib;
  const tex = (t) =>
    t.replace(/[\\{}%&#_$^~]/g, (c) =>
      c === '\\' ? '\\textbackslash{}' : c === '^' || c === '~' ? `\\${c}{}` : `\\${c}`
    );
  return bib.map((b, i) => (b.text || refs[i] == null ? b : { ...b, text: tex(refs[i]) }));
}

// a picture's bytes: the ones added here, or the program reads them from the project's folder
async function assetBytesOf(name) {
  const b = assets.get(name);
  return b ? b : new Uint8Array(await be.assetBytes(name));
}
// a picture as Word takes it: PNG and JPEG as they are, a PDF's first page drawn as a PNG
async function pictureFor(name) {
  const bytes = await assetBytesOf(name),
    ext = name.split('.').pop().toLowerCase();
  if (ext === 'pdf') {
    const lib = await loadPdfjs();
    const pdf = await lib.getDocument({ data: bytes.slice(), isEvalSupported: false, ...PDF_DATA }).promise;
    const page = await pdf.getPage(1),
      vp = page.getViewport({ scale: 3 });
    const c = el('canvas');
    c.width = Math.round(vp.width);
    c.height = Math.round(vp.height);
    const g = c.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: g, viewport: vp }).promise;
    const png = new Uint8Array(await (await new Promise((done) => c.toBlob(done, 'image/png'))).arrayBuffer());
    return { bytes: png, ext: 'png', w: (vp.width / 3) * (96 / 72), h: (vp.height / 3) * (96 / 72) };
  }
  if (!/^(png|jpe?g)$/.test(ext)) return null;
  const img = await createImageBitmap(new Blob([bytes]));
  return { bytes, ext: ext === 'png' ? 'png' : 'jpeg', w: img.width, h: img.height };
}

// ---------- deleting a file asks first: the family's prompt, with one way out and one way on ----------
const ask = el('div', 'ask-wrap');
ask.id = 'askDelete';
ask.setAttribute('role', 'alertdialog');
ask.setAttribute('aria-modal', 'true');
const askBox = el('div', 'ask'),
  askTitle = el('p', 'ask-title'),
  askRow = el('div', 'ask-row');
const aCancel = el('button', 'btn soft'),
  aYes = el('button', 'btn primary');
aCancel.type = aYes.type = 'button';
aCancel.id = 'delCancel';
aYes.id = 'delYes';
askRow.append(el('i', 'ask-gap'), aCancel, aYes);
askBox.append(askTitle, askRow);
ask.appendChild(askBox);
document.body.appendChild(ask);
let askDo = null;
function askIt(title, then) {
  askTitle.textContent = title;
  aCancel.textContent = T('取消');
  aYes.textContent = T('删除');
  askDo = then;
  ask.classList.add('on');
  // the safe way out takes focus: Delete then Enter must not delete the file
  aCancel.focus();
}
function closeAsk() {
  if (!askDo) return false;
  ask.classList.remove('on');
  askDo = null;
  return true;
}
aCancel.addEventListener('click', () => {
  sound();
  closeAsk();
  view.focus();
});
aYes.addEventListener('click', () => {
  sound();
  const d = askDo;
  closeAsk();
  if (d) d();
  view.focus();
});
ask.addEventListener('keydown', (e) => {
  e.stopPropagation();
  if (e.key === 'Escape') {
    sound();
    closeAsk();
    view.focus();
  }
});

// ---------- opening ----------
// Opening a file opens the paper it belongs to: the program reads the folder of its main file and answers with every
// text file in it, and the names of its pictures. A folder dropped on the window is a paper too; its main file is found
// here.
async function openPaper(path) {
  const r = await be.openFile(path);
  if (r.status !== 'ok') return r;
  const pr = r.project,
    texts = pr.files.map((f) => [f.name, f.text.replace(/\r\n?/g, '\n')]);
  let main = null,
    show = pr.opened;
  if (!pr.opened) {
    // a folder: the main file is the one that begins a document
    main = mainOf(texts.filter((x) => /\.(tex|ltx|typ)$/i.test(x[0])));
    if (!main) return { status: 'nomain' };
    const at = await be.adopt(r.dir, main);
    if (!at) return { status: 'nomain' };
    r.path = at;
    r.name = main.replace(/^.*\//, '');
    r.dir = at.replace(/[\\/][^\\/]*$/, '');
    show = main;
  } else if (/\.(tex|ltx|typ)$/i.test(pr.opened)) {
    // a chapter opens with the thesis it belongs to; the editor shows the chapter
    main = mainOf(texts.filter((x) => /\.(tex|ltx|typ)$/i.test(x[0]))) || pr.opened;
  } else main = pr.opened;
  // the main file first, then the rest by name
  const files = texts
    .map(([name, text]) => ({ name, text }))
    .sort((a, b) => (a.name === main ? -1 : b.name === main ? 1 : a.name.localeCompare(b.name)));
  const enc = Object.fromEntries(pr.files.filter((f) => f.encoding).map((f) => [f.name, f.encoding]));
  r.paper = { main, show, files, assets: pr.assets.map((a) => a.name), enc };
  return r;
}
// the main file is the one that begins a document: the shallowest, then one named like a main file, then the one that
// pulls in the most others
function mainOf(texts) {
  const score = ([name, text]) => {
    const body = text.replace(/(^|[^\\])%.*$/gm, '$1');
    if (
      !/\\documentclass/.test(body)
      || !/\\begin\{document\}/.test(body)
      || /\\documentclass(\[[^\]]*\])?\{(standalone|subfiles)\}/.test(body)
    )
      return null;
    const depth = name.split('/').length - 1,
      named = /^(main|thesis|paper|manuscript|report|article|document)\.tex$/i.test(name.split('/').pop());
    return depth * 1000 - (named ? 100 : 0) - body.split('\n').filter((l) => pulledIn(l, '')).length;
  };
  const ranked = texts
    .filter((x) => !isTyp(x[0]))
    .map((x) => [x[0], score(x)])
    .filter((x) => x[1] != null)
    .sort((a, b) => a[1] - b[1]);
  if (ranked.length) return ranked[0][0];
  // a Typst project: the file no other one includes, the shallowest, main.typ first
  const typs = texts.filter((x) => isTyp(x[0])),
    pulled = new Set();
  for (const [name, text] of typs)
    for (const l of text.split('\n')) {
      const n = includedBy(l, name);
      if (n) pulled.add(n);
    }
  const free = typs
    .map((x) => x[0])
    .filter((n) => !pulled.has(n))
    .sort(
      (a, b) =>
        a.split('/').length - b.split('/').length
        || (/(^|\/)main\.typ$/i.test(b) ? 1 : 0) - (/(^|\/)main\.typ$/i.test(a) ? 1 : 0)
    );
  return free[0] || null;
}
// paper: { main, show, files: [{ name, text }], assets: [name], enc: { name: encoding } }; a single file is a project
// of one
function hold(pr) {
  closeAsk();
  project = { main: pr.main, files: pr.files.map((f) => f.name) };
  states.clear();
  savedText.clear();
  assets.clear();
  encodings.clear();
  unsavedAssets.clear();
  onDisk.clear();
  warns = [];
  renames = [];
  removed = [];
  for (const a of pr.assets || []) assets.set(a, null);
  for (const [n, e] of Object.entries(pr.enc || {})) encodings.set(n, e);
  pr.files.forEach((f) => {
    states.set(f.name, EditorState.create({ doc: f.text, extensions: editorExtensions(f.name) }));
    savedText.set(f.name, pr.fresh ? null : f.text);
    if (!pr.fresh) onDisk.add(f.name);
  });
  fileName = pr.show || pr.main;
  opened = true;
  root.classList.add('code');
  view.setState(states.get(fileName));
  langEl.textContent = langOf(fileName);
  showEnc(fileName);
  showPagesFor(project.main);
  const bib = project.files.find(isBib);
  bibEntries = readBib(bib ? textOf(bib) : bibLoaded);
  watchBibs();
  shownSrc = null;
  problem = null;
  engineRun++;
  shownPdf = null;
  if (fileName !== shell.fileName) shell.named({ name: fileName });
  setTree(project.files.length > 1);
  syncPos();
  setNow();
  placedPill = '';
  syncBar();
  noteDirty();
  paper.scrollTop = 0;
  if (!reduce)
    shadow
      .querySelectorAll('.pages')
      .forEach((p) => p.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 420, easing: EASE }));
}
// back to nothing: the family's empty window
function letGo() {
  closeAsk();
  opened = false;
  project = null;
  fileName = '';
  setTree(false);
  root.classList.remove('code', 'eq-editing', 'no-bar');
  shadow.replaceChildren();
  states.clear();
  savedText.clear();
  assets.clear();
  encodings.clear();
  unsavedAssets.clear();
  onDisk.clear();
  renames = [];
  removed = [];
  warns = [];
  problem = null;
  shownSrc = null;
  engineRun++;
  shownPdf = null;
  shell.saveReady(false);
}
const BLANK = String.raw`\documentclass[12pt]{ctexart}
\usepackage{amsmath}

\title{}
\author{}

\begin{document}
\maketitle

\section{}

\end{document}
`;
const BLANK_EN = String.raw`\documentclass[12pt]{article}
\usepackage{amsmath}

\title{}
\author{}

\begin{document}
\maketitle

\section{}

\end{document}
`;
const TYP_BLANK = `#set page(paper: "a4", margin: 2.5cm, numbering: "1")
#set text(font: ("Times New Roman", "SimSun"), size: 12pt, lang: "zh", region: "cn")
#set par(justify: true, first-line-indent: (amount: 2em, all: true), leading: 0.9em)
#set heading(numbering: "1.1")

#align(center, text(18pt, weight: "bold")[])

=${' '}
`;
const TYP_BLANK_EN = `#set page(paper: "a4", margin: 2.5cm, numbering: "1")
#set text(size: 11pt, lang: "en")
#set par(justify: true)
#set heading(numbering: "1.1")

#align(center, text(17pt, weight: "bold")[])

=${' '}
`;
// a new paper: Chinese where the window is in Chinese, English otherwise, with the caret in its title
async function newPaper(kind) {
  const typ = kind === 'typ',
    zh = /^zh/.test(root.lang || '');
  const text = typ ? (zh ? TYP_BLANK : TYP_BLANK_EN) : zh ? BLANK : BLANK_EN;
  await be.newProject();
  const name = T('未命名') + (typ ? '.typ' : '.tex');
  shell.opened({
    status: 'ok',
    path: null,
    dir: null,
    name,
    paper: { main: name, show: name, files: [{ name, text }], fresh: true },
  });
  const at = typ ? text.indexOf(')[]') + 2 : text.indexOf('\\title{') + 7;
  view.dispatch({ selection: { anchor: at } });
  view.focus();
}
// files dropped on the window: a picture goes into the paper that is open, at the caret; anything else is opened
const PICTURE = /\.(png|jpe?g|gif|webp|bmp)$/i;
const PICTURE_TYPE = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
};
async function filesDropped(paths) {
  if (opened && PICTURE.test(paths[0])) {
    for (const p of paths.filter((x) => PICTURE.test(x))) {
      let bytes;
      try {
        bytes = new Uint8Array(await be.droppedBytes(p));
      } catch {
        continue;
      }
      const type = PICTURE_TYPE[p.replace(/^.*\./, '').toLowerCase()];
      await addPicture(new Blob([bytes], { type }), p.replace(/^.*[\\/]/, ''));
    }
    return;
  }
  shell.openFiles(paths);
}
// the window's keys when the editor doesn't have them: Escape puts the tool's own things away
function keys(e) {
  if (e.key === 'Escape' && closeAsk()) e.preventDefault();
}

// ---------- language ----------
shell.onLang(() => {
  syncPos();
  drawValid();
  drawTree();
  placedPill = '';
  syncBar();
  kitWords();
});

// ---------- begin ----------
root.classList.add('view-on');
pageBtn.setAttribute('aria-pressed', 'true');
wrapBtn.setAttribute('aria-pressed', 'true');
shell.begin();
// the first time the program opens, the typesetting kit starts coming down
kitGo(be.kitStart);
