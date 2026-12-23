// The comments panel, as DotAny Text has it: one card per commented cell in the order of the sheet, the open one on a
// light pill that slides from card to card, its replies under it, a field to write a new one or an answer.
// Comments live in s.notes ("r,c" → { who, time, text, replies: [{ who, time, text }] }).
import { el, icon, store } from '@dotany/web/shared.js';
import { T } from '@dotany/web/i18n.js';
import { colName } from '../sheet.js';
import { hooks } from '../hooks.js';

// the name the family keeps for whoever writes comments (Text's), else one the window was given, else a neutral one
const AUTHOR_KEY = 'dotany-comment-author';
const me = () => String(store.get(AUTHOR_KEY) || '').trim() || hooks.userName || T('匿名');
const pad = (n) => String(n).padStart(2, '0');
/** A comment's time as shown: YYYY-MM-DD HH:MM in local time ('' when the file gave none). */
export function stamp(t) {
  if (!t) return '';
  const d = new Date(t);
  if (isNaN(d)) return String(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
const keyOf = (r, c) => r + ',' + c,
  rcOf = (k) => k.split(',').map(Number);

export function setupComments(P) {
  const { ctx } = P;
  const st = { active: null, draft: null, replying: null };
  let pillWas = null,
    focusNext = false;
  const addr = (r, c) => colName(c) + (r + 1);
  const field = (name, ph) => {
    const l = el('label', 'field cmt-field'),
      w = el('span', 'field-in'),
      i = document.createElement('input');
    i.type = 'text';
    i.dataset.field = name;
    i.placeholder = T(ph);
    i.setAttribute('aria-label', T(ph));
    i.spellcheck = false;
    i.autocomplete = 'off';
    w.appendChild(i);
    l.appendChild(w);
    return l;
  };
  const turn = () => {
    const t = el('span', 'cmt-turn');
    t.innerHTML = icon('corner-down-right');
    return t;
  };
  const del = (tip, run) => {
    const b = P.button('f-b cmt-del', icon('trash-2'), run);
    b.dataset.tip = T(tip);
    b.setAttribute('aria-label', T(tip));
    return b;
  };
  // one step that changes the comment at k
  const change = (s, k, run) =>
    P.layerStep(s, ['notes'], () => {
      if (!s.notes) s.notes = new Map();
      return run(s.notes);
    });

  function draw(side) {
    const s = ctx.sheet(),
      body = el('div', 'cmt-list'),
      pill = el('i', 'cmt-pl');
    side.textContent = '';
    side.append(el('h3', 'dyn', T('批注')), body);
    body.appendChild(pill);
    if (!s || !s.rows) {
      body.appendChild(el('p', 'side-label cmt-empty dyn', T('当前工作表为空，无法添加批注')));
      return;
    }
    const all = [...(s.notes || new Map())].map(([k, n]) => [...rcOf(k), n]);
    if (st.draft && !(s.notes && s.notes.has(st.draft))) all.push([...rcOf(st.draft), null]);
    all.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    for (const [r, c, n] of all) {
      const k = keyOf(r, c);
      if (!n) {
        const card = el('div', 'cmt-card on draft');
        card.dataset.k = k;
        const who = el('div', 'cmt-who');
        who.appendChild(el('span', 'cmt-name', me()));
        card.append(who, el('div', 'cmt-time', addr(r, c)), field('draft', '写下批注…'));
        body.appendChild(card);
        continue;
      }
      const on = st.active === k,
        card = el('div', 'cmt-card' + (on ? ' on' : ''));
      card.dataset.k = k;
      const note = el('div', 'cmt-note'),
        who = el('div', 'cmt-who'),
        acts = el('span', 'cmt-acts');
      who.appendChild(el('span', 'cmt-name', n.who || T('匿名')));
      if (!(st.replying === k && on))
        acts.appendChild(
          P.button('cmt-act dyn', null, () => {
            st.active = k;
            st.replying = k;
            focusNext = true;
            P.soft(side, draw);
          })
        ).textContent = T('回复');
      acts.appendChild(
        del('删除批注', () => {
          if (st.active === k) st.active = null;
          st.replying = null;
          change(s, k, (m) => void m.delete(k));
        })
      );
      who.appendChild(acts);
      const when = stamp(n.time);
      note.append(
        who,
        el('div', 'cmt-time', addr(r, c) + (when ? ' · ' + when : '')),
        el('div', 'cmt-text', n.text || '')
      );
      card.appendChild(note);
      const reps = el('div', 'cmt-replies');
      (n.replies || []).forEach((x, i) => {
        const rn = el('div', 'cmt-note reply'),
          rw = el('div', 'cmt-who'),
          ra = el('span', 'cmt-acts');
        rw.append(turn(), el('span', 'cmt-name', x.who || T('匿名')));
        ra.appendChild(
          del('删除回复', () => {
            st.replying = null;
            change(s, k, (m) => {
              const o = m.get(k);
              m.set(k, { ...o, replies: o.replies.filter((_, j) => j !== i) });
            });
          })
        );
        rw.appendChild(ra);
        rn.append(rw, el('div', 'cmt-time', stamp(x.time)), el('div', 'cmt-text', x.text || ''));
        reps.appendChild(rn);
      });
      if (on && st.replying === k) {
        const a = el('div', 'cmt-answer'),
          f = field('reply', '回复…');
        f.appendChild(turn());
        a.appendChild(f);
        reps.appendChild(a);
      }
      if (reps.children.length) card.appendChild(reps);
      card.addEventListener('click', (e) => {
        if (e.target.closest('button, input') || st.draft === k) return;
        st.active = k;
        st.replying = null;
        st.draft = null;
        P.selectFile(r, c);
        P.soft(side, draw);
      });
      body.appendChild(card);
    }
    if (!all.length)
      body.appendChild(el('p', 'side-label cmt-empty dyn', T('暂无批注 · 选中单元格后按 {Shift+F2} 添加')));
    // the pill slides from where it was to the open comment
    const onCard = body.querySelector('.cmt-card.on');
    requestAnimationFrame(() => {
      if (!onCard || !onCard.isConnected) {
        pillWas = null;
        return;
      }
      const to = { top: onCard.offsetTop, h: onCard.offsetHeight };
      if (pillWas) {
        pill.style.transition = 'none';
        pill.style.transform = `translateY(${pillWas.top}px)`;
        pill.style.height = pillWas.h + 'px';
        pill.style.opacity = '1';
        void pill.offsetHeight;
        pill.style.transition = '';
      }
      pill.style.transform = `translateY(${to.top}px)`;
      pill.style.height = to.h + 'px';
      pill.style.opacity = '1';
      pillWas = to;
    });
    body.querySelectorAll('.cmt-field input').forEach((inp) => {
      inp.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.isComposing) return;
        const k = inp.closest('.cmt-card').dataset.k;
        if (e.key === 'Escape') {
          e.preventDefault();
          st.draft = null;
          st.replying = null;
          P.soft(side, draw);
          ctx.stage.focus({ preventScroll: true });
          return;
        }
        if (e.key !== 'Enter') return;
        e.preventDefault();
        const t = inp.value.trim();
        if (!t) return;
        const time = new Date().toISOString();
        st.active = k;
        if (inp.dataset.field === 'draft') {
          st.draft = null;
          change(s, k, (m) => void m.set(k, { who: me(), time, text: t, replies: [] }));
        } else {
          st.replying = null;
          change(s, k, (m) => {
            const o = m.get(k);
            m.set(k, { ...o, replies: [...(o.replies || []), { who: me(), time, text: t }] });
          });
        }
      });
    });
    // the field takes the keyboard at once (the panel is in the page by now), so no key typed right after goes to the grid
    if (focusNext) {
      focusNext = false;
      const f = side.querySelector('.cmt-field input');
      if (f) f.focus({ preventScroll: true });
    }
  }

  /** The comment of cell r, c (the selected one by default): its card, or a new one to write in. */
  function addComment(r, c) {
    if (!ctx.opened()) return;
    const s = ctx.sheet();
    if (r == null) {
      const b = P.fileBox();
      r = b.r1;
      c = b.c1;
    }
    const k = keyOf(r, c),
      has = s.notes && s.notes.has(k);
    if (!has && ctx.readOnly()) return ctx.refuse();
    st.active = has ? k : null;
    st.draft = has ? null : k;
    st.replying = has ? k : null;
    focusNext = true;
    P.open('notes');
  }
  // the open comment follows the cell picked on the sheet
  P.selected = () => {
    if (!P.isOn('notes') || st.draft) return;
    const s = ctx.sheet(),
      b = P.fileBox(),
      k = keyOf(b.r1, b.c1);
    if (s.notes && s.notes.has(k) && st.active !== k) {
      st.active = k;
      st.replying = null;
      P.draw('notes');
    }
  };
  P.draws.notes = draw;
  Object.assign(hooks, {
    openComments: () => {
      st.draft = null;
      P.open('notes');
    },
    addComment,
    deleteComment: (r, c) => {
      const s = ctx.sheet(),
        k = keyOf(r, c);
      if (s.notes && s.notes.has(k)) change(s, k, (m) => void m.delete(k));
    },
  });
}
