// A Word file's comments on the page: the words they are on, the panel that lists them, and adding, answering and
// removing them. Where each comment is lives in the `comment` marks; what each one says lives in the document's
// `comments` attribute, so every change here is one step of the editor's history and Ctrl+Z takes it back.
import { Plugin, PluginKey, TextSelection } from 'prosemirror-state';
import { Decoration, DecorationSet } from 'prosemirror-view';
import { inkfall as fieldInk } from '@dotany/web/inkfall-input.js';
import { MOVE } from '@dotany/web/shell/morph.js';
import { app, el, reduce, root, sound, store } from '@dotany/web/shared.js';
import { schema } from './schema.js';
import { markWords } from './doc-edit.js';
import { T } from './i18n.js';
import { ICON } from './icons.js';
import * as be from './backend.js';

const M = schema.marks,
  N = schema.nodes;
const key = new PluginKey('comments');

// ---------- the thread, the words ----------

const listOf = (state) => state.doc.attrs.comments || [];
const byId = (list, id) => list.find((c) => c.id === id);
/** The comment a thread starts with. */
function rootOf(list, id) {
  let c = byId(list, id);
  const seen = new Set();
  while (c && c.parent != null && byId(list, c.parent) && !seen.has(c.id)) {
    seen.add(c.id);
    c = byId(list, c.parent);
  }
  return c ? c.id : id;
}
const threadIds = (list, rootId) => list.filter((c) => rootOf(list, c.id) === rootId).map((c) => c.id);

/** Every comment number with marks in the document, and where its words first start. */
function placesOf(doc) {
  const first = new Map();
  doc.descendants((n, pos) => {
    if (n.type === N.table) return false;
    if (!n.isInline) return true;
    for (const m of n.marks) if (m.type === M.comment && !first.has(m.attrs.id)) first.set(m.attrs.id, pos);
    return false;
  });
  return first;
}

/** The ranges a comment's mark covers. */
function rangesOf(doc, id) {
  const out = [];
  doc.descendants((n, pos) => {
    if (n.type === N.table) return false;
    if (!n.isInline) return true;
    if (n.marks.some((m) => m.type === M.comment && m.attrs.id === id)) {
      const last = out[out.length - 1];
      if (last && last.to === pos) last.to = pos + n.nodeSize;
      else out.push({ from: pos, to: pos + n.nodeSize });
    }
    return false;
  });
  return out;
}

/** The threads to list: in the order their words come, then the ones the editor can't move, in the file's order. */
function threadsOf(state) {
  const list = listOf(state),
    places = placesOf(state.doc);
  const roots = list.filter((c) => rootOf(list, c.id) === c.id && (c.fixed || places.has(c.id)));
  roots.sort((a, b) => (places.get(a.id) ?? Infinity) - (places.get(b.id) ?? Infinity));
  return roots.map((r) => ({ root: r, replies: list.filter((c) => c.id !== r.id && rootOf(list, c.id) === r.id) }));
}

// ---------- the words of the comment being looked at, lit ----------

export const commentsPlugin = new Plugin({
  key,
  state: {
    init: () => ({ active: null, draft: null }),
    apply(tr, st) {
      const m = tr.getMeta(key);
      let next = m ? { ...st, ...m } : st;
      if (next.draft && tr.docChanged) {
        const from = tr.mapping.map(next.draft.from, 1),
          to = tr.mapping.map(next.draft.to, -1);
        next = { ...next, draft: from < to ? { from, to } : null };
      }
      return next;
    },
  },
  props: {
    // the words a comment is being written for; an open comment's words are shaded through its own marks (`shade`)
    decorations(state) {
      const { draft } = key.getState(state);
      return draft
        ? DecorationSet.create(state.doc, [Decoration.inline(draft.from, draft.to, { class: 'cmt-on' })])
        : null;
    },
    // a click on words with a comment opens that comment; anywhere else lets it go. The caret is put where the click
    // was in the same step: a step of its own during the click would put the old caret back
    handleClick(view, pos, event) {
      if (app.kind !== 'doc' || event.shiftKey) return false;
      const st = key.getState(view.state),
        $pos = view.state.doc.resolve(pos),
        list = listOf(view.state);
      const marks = [
        ...($pos.nodeAfter ? $pos.nodeAfter.marks : []),
        ...($pos.nodeBefore ? $pos.nodeBefore.marks : []),
      ];
      const hit = marks.find((m) => m.type === M.comment && byId(list, m.attrs.id));
      const active = hit ? rootOf(list, hit.attrs.id) : null;
      if (active === st.active || (active == null && st.draft)) return false;
      replying = null;
      view.dispatch(
        view.state.tr
          .setSelection(TextSelection.create(view.state.doc, pos))
          .setMeta(key, { active, draft: null })
          .setMeta('addToHistory', false)
      );
      if (active != null) reveal(active, true);
      return true;
    },
  },
  view: () => ({ update: (v, prev) => changed(v, prev) }),
});

// ---------- the panel ----------

let shell = null,
  getView = null,
  panel = null,
  button = null,
  author = null,
  replying = null,
  focusField = false,
  nextId = 0;
const view = () => getView();
const state = () => view().state;
const editable = () => app.kind === 'doc' && !root.classList.contains('locked');
const isOpen = () => !!panel && panel.classList.contains('on');

/** Word writes local time with a Z after it; shown as it reads. */
const when = (d) => (d ? d.replace(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}).*$/, '$1 $2') : '');
function wordNow() {
  const d = new Date(),
    p = (n) => String(n).padStart(2, '0');
  const local = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}Z`;
  return { date: local, utc: d.toISOString().replace(/\.\d+Z$/, 'Z') };
}
const initialsOf = (name) => {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '';
  if (/^[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(words[0]))
    return [...words[0]][0];
  return words
    .map((w) => [...w][0].toUpperCase())
    .join('')
    .slice(0, 3);
};

function setActive(id, extra = {}) {
  const v = view();
  v.dispatch(v.state.tr.setMeta(key, { active: id, ...extra }).setMeta('addToHistory', false));
}

// opened by a click on words or from the floating bar: as the top-bar button would, without its sound
function open() {
  if (isOpen()) return;
  shell.closeAll();
  panel.classList.add('on');
  button.setAttribute('aria-pressed', 'true');
}
function close() {
  panel.classList.remove('on');
  button.setAttribute('aria-pressed', 'false');
}

/** Opens a comment's thread in the panel and lights its words. */
function show(id, fromWords) {
  replying = null;
  setActive(id, { draft: null });
  reveal(id, fromWords);
}
function reveal(id, fromWords) {
  open();
  render();
  const card = panel.querySelector(`.cmt-card[data-id="${id}"]`);
  if (card) card.scrollIntoView({ block: 'nearest', behavior: fromWords ? 'smooth' : 'auto' });
}

// the panel is drawn again as the document changes; what is being typed stays, and keeps the keyboard
let typed = null;
function field(name, placeholder, onEnter, onCancel) {
  // the family's underline field (the save card's name): a quiet line, drawn in the text's colour while it is typed in
  const w = el('label', 'field cmt-field'),
    box = el('span', 'field-in'),
    i = document.createElement('input');
  i.dataset.field = name;
  if (typed && typed.name === name) {
    i.value = typed.value;
    if (typed.focused) focusField = true;
  }
  i.type = 'text';
  i.placeholder = T(placeholder);
  i.spellcheck = false;
  i.autocomplete = 'off';
  i.setAttribute('aria-label', T(placeholder));
  box.appendChild(i);
  w.appendChild(box);
  i.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      const text = i.value.trim();
      if (text) onEnter(text);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onCancel();
    }
  });
  fieldInk(i);
  // the panel may be drawn again before the next frame: the field there then is the one to type in
  if (focusField) {
    focusField = false;
    requestAnimationFrame(() => {
      const now = panel.querySelector(`.cmt-field input[data-field="${name}"]`);
      if (!now) return;
      now.focus();
      now.setSelectionRange(now.value.length, now.value.length);
    });
  }
  return { w, i };
}

/** The small turn before an answer and before the field one is written in (Lucide's corner-down-right). */
function turn() {
  const t = el('span', 'cmt-turn');
  t.innerHTML = ICON.answer.replace('class="i"', 'class="i cmt-mark"');
  return t;
}

// a quiet action on a comment's line: shown while the comment is open or under the pointer
function action(cls, html, label, run) {
  const b = el('button', cls);
  b.type = 'button';
  b.innerHTML = html;
  b.setAttribute('aria-label', label);
  b.addEventListener('mousedown', (e) => e.preventDefault());
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    sound();
    run();
  });
  return b;
}

function note(c, canEdit, onReply) {
  const n = el('div', 'cmt-note' + (c.parent != null ? ' reply' : ''));
  const who = el('div', 'cmt-who');
  // an answer is marked by a small turn, in the space it is indented by
  if (c.parent != null) who.appendChild(turn());
  who.appendChild(el('span', 'cmt-name', c.author || T('匿名')));
  if (canEdit) {
    const acts = el('span', 'cmt-acts');
    if (onReply) {
      const r = action('cmt-act cmt-reply', '', T('回复'), onReply);
      r.textContent = T('回复');
      acts.appendChild(r);
    }
    const label = T(c.parent != null ? '删除回复' : '删除批注');
    const del = action('f-b cmt-del', ICON.trash, label, () => remove(c.id));
    del.dataset.tip = label;
    acts.appendChild(del);
    who.appendChild(acts);
  }
  // the name and what can be done on one line, the time under it: the line keeps its length whether the actions show
  n.append(who, el('div', 'cmt-time', when(c.date)), el('div', 'cmt-text', c.text));
  return n;
}

function render() {
  if (!panel || !isOpen()) return;
  // something is folding away: the list is drawn again once it has, from the document as it then is
  if (folding) {
    renderAfter = true;
    return;
  }
  const st = state(),
    { active, draft } = key.getState(st),
    threads = threadsOf(st),
    canEdit = editable();
  const scroll = panel.scrollTop,
    input = panel.querySelector('.cmt-field input');
  typed = input ? { name: input.dataset.field, value: input.value, focused: document.activeElement === input } : null;
  title.textContent = T('批注');
  // the comments are drawn again; the pill stays, so it can slide from the last one to the next
  [...list.children].forEach((c) => c !== pill && c.remove());
  const body = list;
  const keyed = (node, k) => {
    node.dataset.k = k;
    return node;
  };
  // a comment being written stands where it will be, among the others in the order of their words, already open
  const places = draft ? placesOf(st.doc) : null;
  let draftCard = null;
  if (draft) {
    draftCard = keyed(el('div', 'cmt-card on draft'), 'draft');
    const who = el('div', 'cmt-who');
    who.appendChild(el('span', 'cmt-name', authorName() || T('匿名')));
    draftCard.append(who, field('draft', '写下批注…', (text) => add(text), cancelDraft).w);
  }
  const placeDraft = (beforeId) => {
    if (!draftCard || draftCard.isConnected) return;
    if (beforeId == null || (places.get(beforeId) ?? Infinity) > draft.from) body.appendChild(draftCard);
  };
  for (const t of threads) {
    placeDraft(t.root.id);
    const on = !draft && t.root.id === active,
      fixed = t.root.fixed || t.replies.some((r) => r.fixed);
    const card = keyed(el('div', 'cmt-card' + (on ? ' on' : '') + (t.root.done ? ' done' : '')), 'c' + t.root.id);
    card.dataset.id = t.root.id;
    const edits = canEdit && !fixed;
    const startReply = () => {
      if (t.root.id !== active) setActive(t.root.id, { draft: null });
      replying = t.root.id;
      focusField = true;
      render();
    };
    card.appendChild(note(t.root, edits, replying === t.root.id && on ? null : startReply));
    // the answers under the comment, and the one being written with them
    const answers = el('div', 'cmt-replies');
    for (const r of t.replies) answers.appendChild(keyed(note(r, edits, null), 'n' + r.id));
    if (on && edits && replying === t.root.id) {
      const name = 'reply' + t.root.id;
      const box = keyed(el('div', 'cmt-answer'), 'a' + t.root.id);
      const close = () =>
        fold(box.parentElement.childElementCount === 1 ? box.parentElement : box, false, () => {
          replying = null;
          render();
          view().focus();
        });
      const f = field(name, '回复…', (text) => reply(t.root.id, text), close);
      f.w.appendChild(turn());
      box.appendChild(f.w);
      answers.appendChild(box);
    }
    if (answers.childElementCount) card.appendChild(answers);
    if (on && fixed) card.appendChild(el('p', 'cmt-fixed', T('此批注位于暂不支持编辑的区域，仅支持查看。')));
    card.addEventListener('click', () => {
      if (t.root.id === active) return;
      sound();
      show(t.root.id, false);
      const first = rangesOf(state().doc, t.root.id)[0];
      if (first) {
        const coords = view().coordsAtPos(first.from);
        const sc = document.querySelector('.scroll');
        const box = sc.getBoundingClientRect();
        if (coords.top < box.top + 160 || coords.bottom > box.bottom - 80)
          sc.scrollBy({ top: coords.top - box.top - box.height / 3, behavior: 'smooth' });
      }
    });
    body.appendChild(card);
  }
  placeDraft(null);
  if (!draft && !threads.length) body.appendChild(keyed(el('p', 'side-label cmt-empty', T('暂无批注')), 'empty'));
  panel.scrollTop = scroll;
  typed = null;

  // what wasn't there the last time unfolds: a whole comment, the first answer with its place, or one more answer
  const before = shown,
    unfolding = [];
  shown = new Set([...list.querySelectorAll('[data-k]')].map((n) => n.dataset.k));
  for (const n of list.children) {
    const k = n.dataset.k;
    if (!k) continue;
    if (!before.has(k)) {
      unfolding.push(n);
      continue;
    }
    const box = n.querySelector(':scope > .cmt-replies');
    if (!box) continue;
    const kids = [...box.children],
      fresh = kids.filter((s) => !before.has(s.dataset.k));
    if (!fresh.length) continue;
    // the place for answers comes with the first one; an answer written in its field grows from the field
    if (fresh.length === kids.length && !fresh.some((s) => grownFrom.has(s.dataset.k))) unfolding.push(box);
    else unfolding.push(...fresh);
  }
  // the pill goes to where things will be once open; while they open it moves with them, on the same timing
  const how = placePill();
  const unfoldNow = wasDrawn && !reduce;
  wasDrawn = true;
  if (unfoldNow && unfolding.length) {
    unfolding.forEach((n) => unfold(n, grownFrom.get(n.dataset.k)));
    // the open comment as it is now, at the start of the unfolding, to where it will be
    if (how === 'stays') movePill(geometry(list.querySelector('.cmt-card.on')), { ...pillAt });
  }
  grownFrom.clear();
}

// ---------- folding away, unfolding, and the pill keeping up ----------
let shown = new Set(),
  wasDrawn = false,
  folding = false,
  renderAfter = false;
// what a new piece grows from instead of nothing: a comment from the one being written, an answer from its field
const grownFrom = new Map();
const SIZE = ['paddingTop', 'paddingBottom', 'marginTop', 'borderTopWidth'];
function sized(n, to) {
  n.style.boxSizing = 'border-box';
  n.style.overflow = 'hidden';
  const a = n.animate(to, MOVE);
  a.onfinish = a.oncancel = () => {
    n.style.boxSizing = '';
    n.style.overflow = '';
  };
  return a;
}
// the space between answers belongs to the second one: when the first comes or goes, the next one's space comes or goes too
const nextSpace = (n, appearing) => {
  const next = n.previousElementSibling ? null : n.nextElementSibling;
  if (!next) return;
  const space = getComputedStyle(next).marginTop;
  next.animate(
    appearing ? [{ marginTop: '0px' }, { marginTop: space }] : [{ marginTop: space }, { marginTop: '0px' }],
    {
      ...MOVE,
      fill: appearing ? 'none' : 'forwards',
    }
  );
};
/** A piece of the list unfolds from nothing (or from the height of what it replaces), with --t-2. */
function unfold(n, from) {
  const cs = getComputedStyle(n);
  const end = { height: n.offsetHeight + 'px', opacity: 1 };
  for (const k of SIZE) end[k] = cs[k];
  const start = from != null ? { ...end, height: from + 'px' } : { height: '0px', opacity: 0 };
  if (from == null) {
    for (const k of SIZE) start[k] = '0px';
    nextSpace(n, true);
  }
  sized(n, [start, end]);
}
/** A piece of the list folds away with --t-2; then the document changes. Taking the open comment, the pill goes too. */
function fold(n, pillGoes, then) {
  if (reduce || !n || !n.isConnected) return then();
  const cs = getComputedStyle(n);
  const start = { height: n.offsetHeight + 'px', opacity: 1 };
  const end = { height: '0px', opacity: 0 };
  for (const k of SIZE) {
    start[k] = cs[k];
    end[k] = '0px';
  }
  // where the open comment will be once this is gone, found by leaving it out for a moment (nothing is painted meanwhile)
  const card = list.querySelector('.cmt-card.on');
  let to = null;
  if (card === n) to = { top: card.offsetTop, h: 0 };
  else if (card) {
    const next = n.previousElementSibling ? null : n.nextElementSibling;
    const was = [n.style.display, next && next.style.marginTop];
    n.style.display = 'none';
    if (next) next.style.marginTop = '0px';
    to = geometry(card);
    n.style.display = was[0];
    if (next) next.style.marginTop = was[1];
  }
  const from = geometry(card);
  if (pillGoes) {
    pillOn = false;
    pillKey = null;
    pill.style.opacity = '0';
  }
  nextSpace(n, false);
  folding = true;
  const a = sized(n, [start, end]);
  a.effect.updateTiming({ fill: 'forwards' });
  if (card) movePill(from, to);
  a.onfinish = () => {
    folding = false;
    renderAfter = false;
    then();
    if (renderAfter) render();
  };
}

// ---------- the open comment's pill: it slides from one comment to the next, as the family marks what is chosen ----------
let title = null,
  list = null,
  pill = null,
  pillOn = false,
  pillKey = null,
  // the comment written in place of the one being written: the pill stays on it rather than sliding
  pillBecomes = null;
const geometry = (card) => (card ? { top: card.offsetTop, h: card.offsetHeight } : null);
let pillAt = { top: 0, h: 0 };
function setPill(at) {
  pillAt = at;
  pill.style.transform = `translateY(${at.top}px)`;
  pill.style.height = at.h + 'px';
}
/** Where the pill is, to where it goes: one animation on the family's timing (MOVE), the one the pieces fold and
 *  unfold with, so the pill and its comment are the same size in every frame. */
function movePill(from, to) {
  if (reduce || !from || !to) return;
  pill.style.transition = 'opacity var(--t-2) var(--e-out)';
  setPill(to);
  if (from.top === to.top && from.h === to.h) return;
  pill.animate(
    [
      { transform: `translateY(${from.top}px)`, height: from.h + 'px' },
      { transform: `translateY(${to.top}px)`, height: to.h + 'px' },
    ],
    MOVE
  );
}
/** The pill onto the open comment: 'slides' there from another, 'stays' on the same one (or fades in), or 'off'. */
function placePill() {
  const card = list.querySelector('.cmt-card.on');
  if (!card) {
    pillOn = false;
    pillKey = null;
    pill.style.opacity = '0';
    return 'off';
  }
  const k = card.dataset.k;
  const same = pillKey === k || (pillBecomes && pillBecomes[0] === pillKey && pillBecomes[1] === k);
  const slide = pillOn && !same && !reduce;
  pillBecomes = null;
  pillKey = k;
  // sliding from one comment to another (--t-3); fading in the first time, where it belongs; or staying on this one.
  // Staying leaves the transition as it is: the panel is often drawn twice as a comment opens, and a slide still on its
  // way must not be cut short (unfolding and folding set their own, in movePill)
  if (slide) pill.style.transition = '';
  else if (!pillOn) pill.style.transition = 'opacity var(--t-2) var(--e-out)';
  setPill(geometry(card));
  pillOn = true;
  pill.style.opacity = '1';
  return slide ? 'slides' : 'stays';
}
// ---------- adding, answering, removing ----------

function takeId() {
  const used = listOf(state()).map((c) => c.id + 1);
  nextId = Math.max(nextId, ...used);
  return nextId++;
}
/** Where Text keeps the name new comments are signed with; empty means the account's own. */
export const AUTHOR_KEY = 'dotany-comment-author';
const authorName = () => String(store.get(AUTHOR_KEY) || '').trim() || author || '';
/** Who a tracked change is made by and when, as Word records it: the name comments are signed with, to the minute. */
export const changeSigner = () => ({
  author: authorName() || null,
  date: wordNow().date.replace(/:\d\d(Z)$/, ':00$1'),
});
/** The account's own name, as the system gives it: what an empty setting signs with. */
export const accountName = () => signature();
async function signature() {
  if (author == null) {
    try {
      author = (await be.commentAuthor()) || '';
    } catch {
      author = '';
    }
  }
  return author;
}
function freshComment(text, parent) {
  const name = authorName();
  return {
    id: takeId(),
    author: name,
    initials: initialsOf(name),
    text,
    ...wordNow(),
    ...(parent != null ? { parent } : {}),
  };
}

/** Whether the selection can take a comment: words, in a Word file being edited, outside a table. */
export function canComment(st = state()) {
  if (!editable()) return false;
  const { from, to, empty } = st.selection;
  if (empty) return false;
  let words = false;
  st.doc.nodesBetween(from, to, (n) => {
    if (n.type === N.table) return false;
    if (n.isText) words = true;
    return !words;
  });
  return words;
}

/** From the floating bar: the selected words get a comment, written in the panel. */
export function startComment() {
  if (!canComment()) return;
  const { from, to } = state().selection;
  signature();
  replying = null;
  focusField = true;
  setActive(null, { draft: { from, to } });
  open();
  render();
  panel.scrollTop = 0;
}
function cancelDraft() {
  fold(list.querySelector('.cmt-card.draft'), true, () => {
    setActive(null, { draft: null });
    render();
    view().focus();
  });
}
function add(text) {
  const st = state(),
    { draft } = key.getState(st);
  if (!draft) return;
  const c = freshComment(text);
  const mark = M.comment.create({ id: c.id });
  const tr = st.tr;
  markWords(tr, draft.from, draft.to, mark);
  tr.setDocAttribute('comments', [...listOf(st), c]);
  // the words are done with: the caret goes after them, and the floating bar with the selection
  tr.setSelection(TextSelection.create(tr.doc, draft.to));
  tr.setMeta(key, { draft: null, active: c.id });
  // the comment grows from the one that was being written, and the pill stays on it
  const was = list.querySelector('.cmt-card.draft');
  if (was) {
    grownFrom.set('c' + c.id, was.offsetHeight);
    pillBecomes = ['draft', 'c' + c.id];
  }
  view().dispatch(tr);
  view().focus();
}
/** A new comment on the words from `from` to `to` (outside a table), signed and dated as one added in the panel: one
 *  step of the editor's history. For the `dotany` command's edit job, where nothing is shown. */
export async function addComment(from, to, text) {
  await signature();
  const st = state(),
    c = freshComment(text),
    tr = st.tr;
  markWords(tr, from, to, M.comment.create({ id: c.id }));
  tr.setDocAttribute('comments', [...listOf(st), c]);
  view().dispatch(tr);
  return view().state !== st;
}
function reply(rootId, text) {
  const st = state(),
    c = freshComment(text, rootId),
    tr = st.tr,
    mark = M.comment.create({ id: c.id });
  // an answer covers the same words as the comment it answers, as Word writes it
  for (const r of rangesOf(st.doc, rootId)) tr.addMark(r.from, r.to, mark);
  tr.setDocAttribute('comments', [...listOf(st), c]);
  tr.setMeta(key, { active: rootId });
  replying = null;
  // the answer grows from its field
  const field = list.querySelector(`[data-k="a${rootId}"]`);
  if (field) grownFrom.set('n' + c.id, field.offsetHeight);
  view().dispatch(tr);
}
/** A comment goes with its answers; an answer goes alone. */
function remove(id) {
  const comments = listOf(state());
  if (!byId(comments, id)) return;
  const isRoot = rootOf(comments, id) === id;
  // it folds away first, and what is below moves up; the last answer takes its place with it. Then the document changes,
  // as it is by then
  let n = list.querySelector(isRoot ? `[data-k="c${id}"]` : `[data-k="n${id}"]`);
  if (n && !isRoot && n.parentElement.childElementCount === 1) n = n.parentElement;
  fold(n, isRoot && !!n && n.classList.contains('on'), () => {
    const st = state(),
      now = listOf(st);
    if (!byId(now, id)) return;
    const gone = new Set(isRoot ? threadIds(now, id) : [id]);
    const tr = st.tr;
    for (const g of gone) tr.removeMark(0, st.doc.content.size, M.comment.create({ id: g }));
    tr.setDocAttribute(
      'comments',
      now.filter((x) => !gone.has(x.id))
    );
    tr.setMeta(key, { active: isRoot ? null : key.getState(st).active });
    view().dispatch(tr);
    if (isRoot) view().focus();
  });
}

// ---------- keeping the panel and its button in step ----------

let pending = 0;
// The open comment's words take the selection's shade on the comment's own marks, which stay in the page as it changes:
// the shade fades from one comment's words to the next (a style rule, not new elements, so nothing is drawn again)
let shadeRule = null;
function shade(st) {
  if (!shadeRule) return;
  const { active } = key.getState(st);
  const rule = active == null ? '' : `.ProseMirror .cmt[data-cmt="${active}"] { background-color: var(--sel); }`;
  if (shadeRule.textContent !== rule) shadeRule.textContent = rule;
}

function changed(v, prev) {
  const attrsChanged = v.state.doc.attrs.comments !== prev.doc.attrs.comments,
    stChanged = key.getState(v.state) !== key.getState(prev);
  if (stChanged) shade(v.state);
  if (attrsChanged) syncButton();
  if (attrsChanged || stChanged) {
    render();
    return;
  }
  if (v.state.doc !== prev.doc) {
    clearTimeout(pending);
    pending = setTimeout(() => {
      syncButton();
      render();
    }, 150);
  }
}
function syncButton() {
  if (!button) return;
  const any = app.kind === 'doc' && threadsOf(state()).length > 0;
  root.classList.toggle('has-cmts', any || isOpen());
}

/** A Word file just shown: its comment numbers start where the file's end. */
export function resetComments(next) {
  nextId = next || 0;
  replying = null;
  typed = null;
  wasDrawn = false;
  shown = new Set();
  if (isOpen()) close();
  syncButton();
}

/** The panel and its top-bar button, made once. */
export function createComments(opts) {
  shell = opts.shell;
  getView = opts.getView;
  shadeRule = document.createElement('style');
  shadeRule.id = 'cmt-shade';
  document.head.appendChild(shadeRule);
  panel = shell.sidePanel('comments', 'comments', '批注');
  panel.classList.add('cmts');
  title = el('h3', '', T('批注'));
  list = el('div', 'cmt-list');
  pill = el('i', 'cmt-pl');
  list.appendChild(pill);
  panel.append(title, list);
  button = document.getElementById('commentsBtn');
  button.classList.add('doc-only', 'word-only');
  button.dataset.tip = '批注';
  // the page makes room for the panel while it is open
  new MutationObserver(() => {
    const on = isOpen();
    root.classList.toggle('cmts-open', on);
    if (on) render();
    else {
      replying = null;
      pillOn = false;
      pillKey = null;
      wasDrawn = false;
      shown = new Set();
      pill.style.opacity = '0';
      const st = key.getState(state());
      if (st.draft || st.active != null) setActive(null, { draft: null });
    }
    syncButton();
  }).observe(panel, { attributes: true, attributeFilter: ['class'] });
  // the title follows the language even while the panel is closed and not drawn
  shell.onLang(() => {
    title.textContent = T('批注');
    render();
  });
  signature();
  return { canComment, startComment, reset: resetComments };
}
