// The filter panel: a column's values with how often each is there, which of them are shown, the sort of the rows by
// that column, and its repeated values marked in the sheet.
//
// Showing and hiding values only changes what is shown (s.filters, read by the window's dataRows). Sorting puts the
// rows themselves in a new order, as Excel does: the order before the first sort is kept, so 默认顺序 puts them back. A
// merged cell across the rows can't travel with one row, so it is split first, every cell of it filled with what it
// showed (after a note that says so); going back to the first order merges it again.
import { el } from '@dotany/web/shared.js';
import { T, num } from '@dotany/web/i18n.js';
import { inkfall } from '@dotany/web/inkfall-input.js';
import { colName } from '../sheet.js';
import { moveRows } from '../edit.js';
import { touch } from '../layers.js';
import { showNote } from '../note.js';
import { totalsRow } from './model.js';
import { hooks } from '../hooks.js';

const TICK =
  '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path class="tick" pathLength="1" d="M4 12l5 5L20 6"/></svg>';

export function setupFilter(P) {
  const { ctx } = P;
  const state = (s) => {
    const o = P.own(s);
    if (!o.filter) o.filter = { c: 0, q: '', dup: false };
    return o.filter;
  };
  // the rows a filter and a sort work on: under the frozen or header rows, to the last that holds something
  const span = (s) => {
    const first = ctx.frozenRows(s);
    let last = s.rows.length - 1;
    while (last >= first && !(s.rows[last] || []).some((x) => x !== '' && x != null)) last--;
    // a totals row under the data (a sum or average of the cells above it) stays where it is and is not a value
    while (last > first + 1 && totalsRow(s.rows[last], last)) last--;
    return { first, last };
  };
  const heading = (s, c) => {
    const top = ctx.frozenRows(s);
    return (top || s.headerOn ? ctx.text(s, Math.max(0, top - 1), c) : '') || colName(c);
  };
  const keyOf = (s, r, c) => {
    try {
      return ctx.value(s, r, c);
    } catch {
      return '';
    }
  };
  // each value of column c with how many rows have it, numbers in their order as numbers and blanks last
  function valuesOf(s, c) {
    const { first, last } = span(s),
      counts = new Map(),
      nums = new Map();
    for (let r = first; r <= last; r++) {
      const t = ctx.text(s, r, c);
      counts.set(t, (counts.get(t) || 0) + 1);
      const v = keyOf(s, r, c);
      if (typeof v === 'number') nums.set(t, v);
    }
    const vals = [...counts.keys()].sort(
      (a, b) =>
        (a === '') - (b === '')
        || (nums.has(a) && nums.has(b)
          ? nums.get(a) - nums.get(b)
          : nums.has(a) !== nums.has(b)
            ? nums.has(a)
              ? -1
              : 1
            : a.localeCompare(b, 'zh-CN', { numeric: true }))
    );
    return { vals, counts, rows: Math.max(0, last - first + 1) };
  }

  // ---------- repeated values, marked in the sheet ----------
  let dupFor = null;
  hooks.cellMark = (s, r, c) => {
    const f = s.panel && s.panel.filter;
    if (!f || !f.dup || f.c !== c || r < ctx.frozenRows(s)) return null;
    if (!dupFor || dupFor.s !== s || dupFor.v !== ctx.grid.version) {
      const { counts } = valuesOf(s, c);
      dupFor = { s, v: ctx.grid.version, counts };
    }
    const t = ctx.text(s, r, c);
    return t !== '' && dupFor.counts.get(t) > 1 ? 'dup' : null;
  };
  const redrawCells = (flash) => {
    dupFor = null;
    const s = ctx.sheet();
    s.view = null;
    ctx.layout();
    if (flash)
      requestAnimationFrame(() =>
        ctx.stage.querySelectorAll('.sh-c.dup').forEach((td) => {
          td.classList.remove('flash');
          void td.offsetWidth;
          td.classList.add('flash');
        })
      );
  };

  // ---------- the panel ----------
  function draw(side) {
    const s = ctx.sheet(),
      f = state(s),
      c = Math.min(f.c, Math.max(0, ctx.colCount(s) - 1)),
      { vals, counts, rows } = valuesOf(s, c);
    const body = P.frame(side, '筛选');
    // the column
    const pick = el('div', 'sh-colpick'),
      colBtn = P.button(
        'btn soft sh-colbtn dyn',
        '<span></span>' + P.icon('chevron'),
        () => {
          const n = ctx.colCount(s);
          ctx.shell.openPop(
            colBtn,
            Array.from({ length: n }, (_, i) => ({ value: i, label: heading(s, i), on: i === c, raw: true })),
            (v) => {
              f.c = v;
              f.q = '';
              redrawCells(false);
              P.soft(side, draw);
            }
          );
        },
        'filterCol'
      );
    colBtn.firstChild.textContent = heading(s, c);
    pick.appendChild(colBtn);
    body.appendChild(pick);
    // the order of the rows
    const own = P.own(s);
    const cur = own.sortBy && own.sortBy.c === c ? own.sortBy.dir : 'none';
    body.appendChild(
      P.seg(
        [
          ['none', '默认顺序'],
          ['up', '升序'],
          ['down', '降序'],
        ],
        cur,
        (k) => sortBy(s, c, k),
        'flSort'
      )
    );
    // the search
    const find = el('span', 'fi sh-fsearch'),
      input = document.createElement('input');
    input.type = 'text';
    input.id = 'filterSearch';
    input.placeholder = T('搜索筛选内容');
    input.spellcheck = false;
    input.value = f.q;
    find.appendChild(input);
    body.appendChild(find);
    inkfall(input);
    // the values, each with how many rows hold it
    const list = el('div', 'sh-values');
    list.id = 'filterValues';
    const shown = (v) => !s.filters[c] || s.filters[c].has(v);
    vals.forEach((v) => {
      const n = counts.get(v),
        b = P.button('opt sh-val', '<span></span><span class="ct"></span>' + TICK, () => {
          const set = s.filters[c] ? new Set(s.filters[c]) : new Set(vals);
          if (set.has(v)) set.delete(v);
          else set.add(v);
          if (vals.every((x) => set.has(x))) delete s.filters[c];
          else s.filters[c] = set;
          b.setAttribute('aria-pressed', String(shown(v)));
          viewChanged();
        });
      b.dataset.v = v;
      b.firstChild.textContent = v === '' ? T('（空白）') : v;
      const ct = b.children[1];
      ct.textContent = num(n);
      if (f.dup && v !== '' && n > 1) ct.classList.add('many');
      b.setAttribute('aria-pressed', String(shown(v)));
      list.appendChild(b);
    });
    const search = () => {
      const q = input.value.trim().toLowerCase();
      list.querySelectorAll('.sh-val').forEach((b) => (b.hidden = !!q && !b.dataset.v.toLowerCase().includes(q)));
    };
    search();
    input.addEventListener('input', () => {
      f.q = input.value;
      search();
    });
    input.addEventListener('keydown', (e) => e.stopPropagation());
    body.appendChild(list);
    // what the column holds, in one line
    const blanks = counts.get('') || 0,
      reps = vals.filter((v) => v !== '' && counts.get(v) > 1).length,
      parts = [T('{n} 行', { n: num(rows) }), T('{n} 个不同的值', { n: num(vals.length - (blanks ? 1 : 0)) })];
    if (blanks) parts.push(T('{n} 个空白', { n: num(blanks) }));
    if (reps) parts.push(T('{n} 个重复值', { n: num(reps) }));
    body.appendChild(el('div', 'fl-sum dyn', parts.join(' · ')));
    body.appendChild(
      P.toggle('flDup', '突出显示重复值', f.dup, () => {
        f.dup = !f.dup;
        redrawCells(f.dup);
        P.soft(side, draw);
      })
    );
    const row = el('div', 'side-row');
    row.append(
      P.button(
        'btn soft dyn',
        null,
        () => {
          delete s.filters[c];
          viewChanged();
          P.soft(side, draw);
        },
        'filterAll'
      ),
      P.button(
        'btn soft dyn',
        null,
        () => {
          for (const k of Object.keys(s.filters)) delete s.filters[k];
          f.dup = false;
          viewChanged();
          redrawCells(false);
          P.soft(side, draw);
        },
        'filterNone'
      )
    );
    row.children[0].textContent = T('全选');
    row.children[1].textContent = T('清除条件');
    body.appendChild(row);
  }
  function viewChanged() {
    const s = ctx.sheet();
    s.view = null;
    ctx.stage.scrollTop = 0;
    const top = ctx.frozenRows(s);
    ctx.select(top, ctx.sel().c, top, ctx.sel().c, false);
    ctx.layout();
  }

  // ---------- sorting the rows ----------
  // the merged cells across the rows a sort moves
  const mergesIn = (s, first, last) => (s.merges || []).filter((m) => m.r2 > m.r && m.r2 >= first && m.r <= last);
  function sortBy(s, c, dir) {
    ctx.findHeader();
    const { first, last } = span(s);
    if (last <= first) return;
    const own = P.own(s);
    if (dir === 'none' && !own.ids) return;
    const torn = dir === 'none' ? [] : mergesIn(s, first, last);
    if (torn.length) {
      // the merged cells first: split and filled, after the note says so
      const m0 = torn[0];
      showNote(m0.r, m0.c, {
        title: T('共 {n} 处合并单元格', { n: num(torn.length) }),
        text: T('合并单元格会影响排序与筛选结果。拆分后，各单元格将自动填入原合并值，版面与行对应关系保持一致。'),
        actions: [
          [T('拆分并填充'), () => doSort(s, c, dir, torn)],
          [T('取消'), () => P.draw('filter')],
        ],
        r2: m0.r2,
        c2: m0.c2,
      });
      P.draw('filter');
      return;
    }
    doSort(s, c, dir, []);
  }
  function doSort(s, c, dir, torn) {
    const { first, last } = span(s);
    const own = P.own(s);
    let done = 0;
    const ok = P.bookStep([s], () => {
      if (torn.length) {
        unfill(s, torn);
        own.merged = (own.merged || []).concat(torn.map((m) => ({ ...m })));
      }
      const n = last - first + 1;
      const ids = own.ids && own.ids.length === n ? own.ids : Array.from({ length: n }, (_, k) => k);
      let order = Array.from({ length: n }, (_, k) => first + k);
      if (dir === 'none') order.sort((a, b) => ids[a - first] - ids[b - first]);
      else {
        const keys = order.map((r) => keyOf(s, r, c));
        order.sort((a, b) => {
          const x = keys[a - first],
            y = keys[b - first],
            ex = x === '' || x == null,
            ey = y === '' || y == null;
          // blanks stay at the end both ways, numbers come before words
          if (ex || ey) return ex - ey || a - b;
          const nx = typeof x === 'number',
            ny = typeof y === 'number';
          const d =
            nx && ny
              ? x - y
              : nx !== ny
                ? nx
                  ? -1
                  : 1
                : String(x).localeCompare(String(y), 'zh-CN', { numeric: true });
          return (dir === 'up' ? d : -d) || a - b;
        });
      }
      const nextIds = order.map((r) => ids[r - first]);
      done = moveRows(s, first, order);
      if (done < 0) return false;
      if (s.x) touch(s, 'rows');
      // the window's own sort of what is shown gives way to the rows' own order
      s.sort = null;
      if (dir === 'none') {
        for (const m of own.merged || []) {
          for (let r = m.r; r <= m.r2; r++)
            for (let cc = m.c; cc <= m.c2; cc++) if (r !== m.r || cc !== m.c) setValue(s, r, cc, '');
          (s.merges || (s.merges = [])).push({ r: m.r, c: m.c, r2: m.r2, c2: m.c2 });
        }
        if (own.merged && own.merged.length) touch(s, 'merges');
        own.ids = null;
        own.merged = null;
        own.sortBy = null;
      } else {
        own.ids = nextIds;
        own.sortBy = { c, dir };
      }
    });
    if (!ok) {
      P.draw('filter');
      return;
    }
    dupFor = null;
    P.say(
      dir === 'none'
        ? T('已恢复原始顺序')
        : T(dir === 'up' ? '已按「{name}」升序排列' : '已按「{name}」降序排列', { name: heading(s, c) })
    );
  }
  // a cell's value set directly (inside a step that copies the sheet for undo)
  function setValue(s, r, c, v) {
    while (s.rows.length <= r) s.rows.push([]);
    const row = s.rows[r] || (s.rows[r] = []);
    while (row.length <= c) row.push('');
    row[c] = v;
    if (s.x) {
      (s.x.src[r] || (s.x.src[r] = []))[c] = undefined;
      s.x.touched = true;
    }
  }
  /** Splits the merged cells `list` of sheet `s`: each cell gets what the merge showed and its look. */
  function unfill(s, list) {
    let k = 0;
    for (const m of list) {
      let v;
      try {
        v = ctx.value(s, m.r, m.c);
      } catch {
        v = ctx.text(s, m.r, m.c);
      }
      const top = (s.rows[m.r] || [])[m.c],
        fmt = top && typeof top === 'object' ? top.fmt || '' : '';
      const copy = typeof v === 'number' ? { n: v, fmt } : v == null ? '' : String(v);
      const sid = s.sty && s.sty[m.r] ? s.sty[m.r][m.c] : undefined;
      for (let r = m.r; r <= m.r2; r++)
        for (let c = m.c; c <= m.c2; c++) {
          k++;
          if (r === m.r && c === m.c) continue;
          setValue(s, r, c, copy);
          if (sid !== undefined) (s.sty[r] || (s.sty[r] = []))[c] = sid;
        }
    }
    s.merges = (s.merges || []).filter((m) => !list.includes(m));
    touch(s, 'merges');
    touch(s, 'sty');
    return k;
  }
  /** The cell menu's 拆开合并格并填满: the merged cells in the selection, split and filled after a note. With
   *  `opts` ({ list, then }) the merged cells are given (a sort that would tear them), and `then(s)` runs after they
   *  are split, in the same step to undo; 取消 leaves everything as it was. */
  function askUnfill(opts) {
    const s = ctx.sheet();
    if (ctx.readOnly()) return ctx.refuse();
    let list, b;
    if (opts && opts.list) {
      list = opts.list;
      if (!list.length) return;
      const m0 = list[0];
      b = { r1: m0.r, c1: m0.c, r2: m0.r2, c2: m0.c2 };
    } else {
      b = P.fileBox();
      list = (s.merges || []).filter(
        (m) => m.r >= b.r1 && m.r2 <= b.r2 && m.c >= b.c1 && m.c2 <= b.c2 && (m.r2 > m.r || m.c2 > m.c)
      );
      if (!list.length) return P.say(T('所选区域不含合并单元格'));
    }
    const then = opts && opts.then;
    showNote(b.r1, b.c1, {
      title: T('共 {n} 处合并单元格', { n: num(list.length) }),
      text: T('合并单元格会影响排序与筛选结果。拆分后，各单元格将自动填入原合并值，版面与行对应关系保持一致。'),
      actions: [
        [
          T('拆分并填充'),
          () => {
            let k = 0;
            // moving rows can change formulas on other sheets that point here, so the whole book is one step then
            const ok = P.bookStep(then ? ctx.book().slice() : [s], () => {
              k = unfill(s, list);
              if (then) then(s);
            });
            if (ok && !then) P.say(T('已拆分 {n} 处合并单元格，填充 {k} 个单元格', { n: num(list.length), k: num(k) }));
          },
        ],
        [T('取消'), null],
      ],
      r2: b.r2,
      c2: b.c2,
    });
  }

  P.draws.filter = draw;
  // opened from its button: the selected cell's column
  P.onOpen.filter = () => {
    const s = ctx.sheet();
    if (!s) return;
    ctx.findHeader();
    const f = state(s);
    if (!opening) f.c = ctx.sel().c;
    opening = false;
    f.q = '';
    P.draw('filter');
  };
  let opening = false;
  Object.assign(hooks, {
    drawFilter: (side) => P.soft(side, draw),
    openFilter: (c) => {
      const s = ctx.sheet();
      if (c != null) {
        state(s).c = c;
        opening = !P.isOn('filter');
      }
      P.open('filter');
    },
    askUnfill,
  });
}
