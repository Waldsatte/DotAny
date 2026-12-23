// The one-line card under the top: the link of the selected cells (Ctrl+K), or their list of choices. What is typed
// is kept when the card is left by a press elsewhere, Enter keeps it too, Esc leaves things as they were.
import { el, icon } from '@dotany/web/shared.js';
import { T } from '@dotany/web/i18n.js';
import { keyLabel } from '@dotany/web/keys.js';
import { inkfall } from '@dotany/web/inkfall-input.js';
import { touch } from '../layers.js';
import { hooks } from '../hooks.js';
import { tidyUrl, isWeb, splitChoices, dvAt, setChoices } from './model.js';
import { listFits, MAX_LIST } from '../xlsx.js';

export function setupLineCard(P) {
  const { ctx } = P;
  const card = el('div', 'cfind eqcard');
  card.id = 'lineCard';
  card.setAttribute('role', 'group');
  const row = el('div', 'f-row'),
    lab = el('span', 'eq-lab dyn'),
    wrap = el('span', 'fi'),
    input = document.createElement('input');
  input.type = 'text';
  input.className = 'plain';
  input.id = 'lcIn';
  input.spellcheck = false;
  input.autocomplete = 'off';
  wrap.appendChild(input);
  const fb = (id, run) => {
    const b = P.button('f-b', null, run, id);
    return b;
  };
  const openB = fb('lcOpen', () => {
      const u = tidyUrl(input.value);
      if (isWeb(u) && ed) ctx.followLink({ url: u }, ed.b.r1, ed.b.c1);
    }),
    delB = fb('lcDel', () => finish('remove')),
    okB = fb('lcOk', () => finish('commit'));
  openB.innerHTML = icon('external-link');
  okB.innerHTML = icon('check');
  const tip = (b, t) => {
    b.dataset.tip = t;
    b.setAttribute('aria-label', t);
  };
  tip(openB, T('打开链接'));
  tip(okB, T('完成') + ' · ' + keyLabel('Enter'));
  row.append(lab, wrap, openB, delB, okB);
  card.appendChild(row);
  ctx.shell.place(card);
  if (ctx.shell.translates) ctx.shell.translates(card);
  inkfall(input);

  let ed = null;
  function open(kind) {
    if (!ctx.opened()) return;
    if (ctx.readOnly()) return ctx.refuse();
    if (ed) finish('commit', false);
    if (ed) return;
    ctx.shell.closePop();
    const s = ctx.sheet(),
      b = P.fileBox(),
      link = kind === 'link';
    const here = link ? s.links && s.links.get(b.r1 + ',' + b.c1) : dvAt(s, b.r1, b.c1);
    const orig = link ? (here ? here.url || (here.loc ? '#' + here.loc : '') : '') : here ? here.list.join('、') : '';
    ed = { kind, b, orig, s };
    lab.textContent = T(link ? '链接' : '下拉选项');
    input.placeholder = T(link ? '输入网址或邮箱' : '以顿号或逗号分隔，例如：达标、待改进');
    input.value = orig;
    input.dispatchEvent(new Event('input'));
    openB.hidden = !link;
    openB.disabled = !isWeb(tidyUrl(input.value));
    delB.hidden = !orig;
    delB.innerHTML = icon(link ? 'unlink' : 'trash-2');
    tip(delB, T(link ? '移除链接' : '删除下拉选项'));
    card.classList.add('on');
    setTimeout(() => {
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    });
  }
  function finish(how, focus = true) {
    if (!ed) return;
    // more choices than an XLSX file can hold: the card stays, with what was typed
    if (
      how === 'commit'
      && ed.kind === 'dv'
      && input.value.trim() !== ed.orig
      && !listFits(splitChoices(input.value))
    ) {
      P.say(T('下拉选项总长度不能超过 {n} 个字符', { n: MAX_LIST }));
      if (focus) input.focus();
      return;
    }
    const e = ed;
    ed = null;
    card.classList.remove('on');
    if (how !== 'cancel') {
      const raw = how === 'remove' ? '' : input.value.trim();
      if (raw !== e.orig) {
        if (e.kind === 'link') setLinks(e.s, e.b, raw);
        else {
          const list = splitChoices(raw);
          if (P.layerStep(e.s, ['dv'], () => setChoices(e.s, e.b, list)) && list.length) P.say(T('已设置下拉选项'));
        }
      }
    }
    if (focus) ctx.stage.focus({ preventScroll: true });
  }
  // the links of the cells in box: one address for all of them (none: they lose their links); an empty cell shows
  // what was typed, as in Excel
  function setLinks(s, b, raw) {
    const url = raw.startsWith('#') ? '' : tidyUrl(raw),
      loc = raw.startsWith('#') ? raw.slice(1) : '';
    P.bookStep([s], () => {
      if (!s.links) s.links = new Map();
      for (let r = b.r1; r <= b.r2; r++)
        for (let c = b.c1; c <= b.c2; c++) {
          const k = r + ',' + c,
            was = s.links.get(k);
          if (!url && !loc) {
            s.links.delete(k);
            continue;
          }
          s.links.set(k, url ? { ...(was || {}), url, loc: undefined } : { ...(was || {}), loc, url: undefined });
          const x = (s.rows[r] || [])[c];
          if (x == null || x === '') {
            while (s.rows.length <= r) s.rows.push([]);
            const rowArr = s.rows[r] || (s.rows[r] = []);
            while (rowArr.length <= c) rowArr.push('');
            rowArr[c] = raw;
            if (s.x) {
              (s.x.src[r] || (s.x.src[r] = []))[c] = undefined;
              s.x.touched = true;
            }
          }
        }
      for (const [k, v] of s.links) {
        if (v.url === undefined) delete v.url;
        if (v.loc === undefined) delete v.loc;
        s.links.set(k, v);
      }
      touch(s, 'links');
    });
  }
  input.addEventListener('input', () => {
    if (ed && ed.kind === 'link') openB.disabled = !isWeb(tidyUrl(input.value));
  });
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.isComposing) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      finish('commit');
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      finish('cancel');
    }
  });
  // a press anywhere else keeps what was typed
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (ed && !e.target.closest('#lineCard')) finish('commit', false);
    },
    true
  );

  const removeLink = (r, c) => {
    const s = ctx.sheet(),
      b = r == null ? P.fileBox() : { r1: r, r2: r, c1: c, c2: c };
    if (
      !s.links
      || ![...s.links.keys()].some((k) => within({ r: b.r1, c: b.c1, r2: b.r2, c2: b.c2 }, ...k.split(',').map(Number)))
    )
      return;
    setLinks(s, b, '');
  };
  Object.assign(hooks, {
    openLinkCard: () => open('link'),
    openDvCard: () => open('dv'),
    removeLink,
    removeDv: () => {
      const s = ctx.sheet(),
        b = P.fileBox();
      P.layerStep(s, ['dv'], () => setChoices(s, b, []));
    },
  });
  P.lineCardOpen = () => !!ed;
}
