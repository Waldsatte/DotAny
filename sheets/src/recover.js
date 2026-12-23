// Unsaved work kept while a table is edited, so it can be had back after the window closed without saving (a crash,
// a power cut). A copy is written through the Rust side a moment after the last change (journal_write), thrown away
// once the work is saved or discarded, and offered when the same file is opened again; an unsaved new table is
// offered when the program starts without a file. The copy's text is journal.js's.
import { T, num, date as dateText } from '@dotany/web/i18n.js';
import * as own from './backend.js';
import { colName } from './sheet.js';
import { touch, LAYERS } from './layers.js';
import { pack, unpack, wholeSheet, someCells, sheetFor } from './journal.js';
import { ask, dismissAsk } from './ask.js';

const esc = (s) =>
  String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
// a whole workbook larger than this many cells is not copied after each change: rows inserted into a table of a
// million rows would cost more to write than the work it keeps
const WHOLE_MAX = 1500000;
const WAIT = 2000;
// the day in the language's way, the time as 14:32
const pad = (n) => String(n).padStart(2, '0');
const whenText = (ms) => {
  const d = new Date(ms);
  return dateText(d, { month: 'long', day: 'numeric' }) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
};

/**
 * h: the window (main.js filesHost): opened(), book(), at(), hist() → { list, at, saved } (the undo steps, the one
 * the table is at, the one saved: -1 when it is no longer among them), path() (the open file's path, '' when it has
 * none), name(), kind(), readOnly(), makeSheet(name, rows, widths), apply(si, list), pushHist(entry), afterChange(),
 * drawTabs(), switchTo(i), source(s, r, c), flash(cells), say(text), newBook() → Promise (an empty new workbook opened).
 */
export function setupRecover(h) {
  let key = '',
    timer = 0,
    wrote = false,
    asked = false;
  const keyNow = () => h.path() || key || (key = 'untitled-' + Date.now().toString(36));

  // ---------- writing ----------
  function snapshot() {
    const { list, at, saved } = h.hist();
    if (at === saved) return null;
    const book = h.book();
    const lo = Math.min(at, saved),
      hi = Math.max(at, saved),
      steps = saved < 0 ? null : list.slice(lo + 1, hi + 1);
    const base = {
      name: h.name(),
      kind: h.kind(),
      count: book.length,
      names: book.map((s) => s.name),
      styles: book.styles || null,
    };
    // only cells changed (and their looks with them): those cells, with what they held when saved
    if (steps && !key.startsWith('untitled-') && steps.every((e) => e.cells)) {
      const per = new Map(),
        was = new Map();
      for (const e of steps)
        for (const x of e.cells) {
          const k = x.r + ',' + x.c,
            id = x.s + '|' + k;
          if (!per.has(x.s)) per.set(x.s, new Set());
          per.get(x.s).add(k);
          // ahead of the save: what the first step found; behind it (undone): what the last undone step made
          if (at > saved) {
            if (!was.has(id)) was.set(id, x.old);
          } else was.set(id, x.now);
        }
      const sheets = [...per].map(([i, keys]) => ({
        i,
        name: book[i].name,
        cells: someCells(book[i], keys).map((t) => [
          ...t,
          was.has(i + '|' + t[0] + ',' + t[1]) ? was.get(i + '|' + t[0] + ',' + t[1]) : '',
        ]),
      }));
      return pack({ ...base, edits: sheets.reduce((n, s) => n + s.cells.length, 0), sheets });
    }
    let size = 0;
    for (const s of book) for (const r of s.rows) size += r ? r.length : 0;
    if (size > WHOLE_MAX) return undefined;
    return pack({ ...base, edits: hi - lo, sheets: book.map((s, i) => ({ i, name: s.name, whole: wholeSheet(s) })) });
  }
  async function write() {
    timer = 0;
    if (!h.opened() || h.readOnly()) return;
    const text = snapshot();
    if (text === undefined) return;
    if (text === null) return clear();
    wrote = await own.journalWrite(keyNow(), text);
  }
  /** Something changed: a copy is written a moment after the last change. */
  function changed() {
    if (!h.opened()) return;
    clearTimeout(timer);
    timer = setTimeout(write, WAIT);
  }
  function clear() {
    clearTimeout(timer);
    timer = 0;
    if (wrote || key) own.journalClear(keyNow());
    wrote = false;
  }
  /** The work was saved (perhaps under another name): the copy under the old name goes, the new name is kept. */
  function saved() {
    clear();
    key = '';
    wrote = false;
  }
  /** The window lets go of the table (closed, discarded, another opened): its copy goes when the work was let go. */
  function closed(discarded) {
    clearTimeout(timer);
    timer = 0;
    if (discarded) clear();
    key = '';
    wrote = false;
    dismissAsk();
  }

  // ---------- offering ----------
  const where = (book, i, r, c) => (book.length > 1 ? book[i].name + ' · ' : '') + colName(c) + (r + 1);
  const shortly = (t) => (t.length > 24 ? t.slice(0, 23) + '…' : t);
  const srcText = (x) =>
    x == null || x === '' ? '' : typeof x === 'string' ? x : x.f != null ? String(x.f) : x.n != null ? String(x.n) : '';
  function listOf(kept) {
    const book = h.book(),
      out = [];
    for (const s of kept.sheets) {
      if (!s.cells) continue;
      const i = sheetFor(book, s);
      if (i < 0) continue;
      for (const [r, c, now, , was] of s.cells) {
        if (out.length >= 5) break;
        const head = r > 0 ? srcText((book[i].rows[0] || [])[c]) : '';
        const a = srcText(was),
          b = srcText(now);
        const change = !a ? T('新填入') : `${shortly(a)} → ${shortly(b) || T('（空）')}`;
        out.push(`<li>${esc(where(book, i, r, c))}<span>${esc(shortly(head))}</span><b>${esc(change)}</b></li>`);
      }
    }
    return out.join('');
  }
  async function offer(k, got) {
    const kept = unpack(got.text);
    if (!kept) {
      own.journalClear(k);
      return;
    }
    const when = whenText(got.wrote);
    const n = kept.edits || kept.sheets.length;
    const body =
      esc(
        T('{name} 于 {time} 意外关闭，尚有 {n} 处未保存的更改。', {
          name: kept.name || h.name(),
          time: when,
          n: num(n),
        })
      ) + (got.changed ? ' ' + esc(T('该文件此后已在外部被修改；恢复操作将覆盖外部更改。')) : '');
    const a = await ask({
      title: T('检测到未保存的更改'),
      html: body,
      list: listOf(kept),
      no: T('放弃恢复'),
      yes: T('恢复更改'),
    });
    if (a === 'no') own.journalClear(k);
    if (a !== 'yes') return;
    key = k;
    const done = restore(kept);
    if (done) h.say(T('已恢复 {n} 处更改（尚未保存）', { n: num(n) }));
  }
  /** A file was opened: its unsaved work from before, if any, is offered. */
  async function opened() {
    key = '';
    wrote = false;
    const k = h.path();
    if (!k || h.readOnly()) return;
    const got = await own.journalRead(k);
    if (got && h.path() === k) await offer(k, got);
  }
  /** The program started without a file: an unsaved new table from before is offered (the newest one). */
  async function started() {
    if (asked) return;
    asked = true;
    const list = (await own.journalList()) || [];
    const mine = list.filter((x) => x.key.startsWith('untitled-') && Date.now() - x.wrote > 60000);
    const last = mine[mine.length - 1];
    if (!last || h.opened()) return;
    const got = await own.journalRead(last.key);
    if (!got || h.opened()) return;
    const kept = unpack(got.text);
    if (!kept) return own.journalClear(last.key);
    const when = whenText(got.wrote);
    const a = await ask({
      title: T('检测到未保存的更改'),
      html: esc(
        T('{name} 于 {time} 意外关闭，尚有 {n} 处未保存的更改。', {
          name: kept.name || T('新建表格'),
          time: when,
          n: num(kept.edits || 1),
        })
      ),
      no: T('放弃恢复'),
      yes: T('恢复更改'),
    });
    if (a === 'no') own.journalClear(last.key);
    if (a !== 'yes' || h.opened()) return;
    await h.newBook();
    if (!h.opened()) return;
    key = last.key;
    if (restore(kept)) h.say(T('已恢复 {n} 处更改（尚未保存）', { n: num(kept.edits || 1) }));
  }

  // ---------- putting the work back, as one step to undo ----------
  function restore(kept) {
    const book = h.book();
    if (kept.sheets.every((s) => s.cells)) {
      const flash = [];
      for (const s of kept.sheets) {
        const i = sheetFor(book, s);
        if (i < 0) continue;
        const list = s.cells.map(([r, c, now, sty]) => ({ r, c, now, sty: sty == null ? undefined : sty }));
        if (!list.length) continue;
        h.apply(i, list);
        if (i === h.at()) flash.push(...list.map((x) => [x.r, x.c]));
      }
      h.flash(flash);
      return true;
    }
    // whole sheets: the workbook's sheets as they were kept, each keeping what it knows of its file
    const before = book.slice(),
      styles0 = book.styles;
    const after = kept.sheets.map((k) => {
      const was = book.find((s) => s.name === k.name);
      const s = h.makeSheet(k.name, k.whole.rows, k.whole.widths || {}, was && was.x ? { ...was.x } : null, null);
      Object.assign(s, k.whole.layers);
      s.headerOn = !!k.whole.headerOn;
      s.autoW = { ...(k.whole.autoW || {}) };
      if (s.x) {
        s.x.src = [];
        if (!was || was.rows.length !== s.rows.length) s.x.rowAttr = [];
        for (const l of LAYERS) touch(s, l);
        touch(s, 'rows');
      }
      return s;
    });
    if (!after.length) return false;
    const styles1 = kept.styles && (!styles0 || kept.styles.length >= styles0.length) ? kept.styles : styles0;
    const at0 = h.at();
    const put = (list, styles) => {
      book.length = 0;
      book.push(...list);
      if (styles) book.styles = styles;
      h.drawTabs();
      h.switchTo(Math.min(at0, book.length - 1));
    };
    put(after, styles1);
    h.pushHist({ layer: { undo: () => put(before, styles0), redo: () => put(after, styles1) } });
    return true;
  }

  return { changed, saved, closed, opened, started };
}
