// What the window does around the file itself, beyond reading and writing it: comparing with another version
// (compare.js), quiet notes about cells that look wrong (health.js), unsaved work kept and offered again (recover.js),
// the question before a very large text table is opened, and the note that a file named .xls is really a web page.
// main.js gives it the window (filesHost) and calls what it returns at the moments named there.
import { T, num } from '@dotany/web/i18n.js';
import { showNote } from './note.js';
import { setupCompare } from './compare.js';
import { setupHealth } from './health.js';
import { setupRecover } from './recover.js';
import { ask } from './ask.js';

const esc = (s) =>
  String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
/** Kinds read as tables that can't be written back as they are: saved as XLSX. */
export const FAKE = ['html', 'xml2003'];
/** Past this many rows a text table asks how to open. */
export const BIG = 1000000;

export function initFiles(h) {
  const cmp = setupCompare(h);
  setupHealth(h);
  const rec = setupRecover(h);

  /**
   * A text table of `rows` rows (its header row counted): 'all' to open it only for looking (nothing can be changed),
   * 'cut' to open its first BIG rows.
   */
  async function bigAsk(name, rows) {
    const a = await ask({
      title: T('表格行数较多'),
      html: esc(T('{name} 共 {n} 行；超过 100 万行时，滚动与计算将明显变慢。', { name, n: '\u0000' })).replace(
        '\u0000',
        `<b style="color:var(--text);font-weight:500">${num(rows)}</b>`
      ),
      no: T('只读打开'),
      yes: T('打开前 100 万行'),
    });
    return a === 'yes' ? 'cut' : 'all';
  }

  /** The file just opened is on screen: what it needs to say about itself, then unsaved work from before. */
  function opened(r) {
    const kind = h.kind();
    if (FAKE.includes(kind)) setTimeout(() => fakeNote(r), 300);
    else if (h.cut()) h.say(T('已载入前 {n} 行；原文件保持完整', { n: num(BIG) }));
    rec.opened();
  }
  // under the table's last row in sight: what the file really was, and that saving makes an XLSX
  function fakeNote(r) {
    if (!h.opened() || !FAKE.includes(h.kind())) return;
    const s = h.sheet(),
      [a, b] = h.visibleRows(),
      row = Math.max(a, Math.min(s.rows.length, b - 3));
    const ext = ((r && r.name) || '').match(/\.[^.]+$/);
    const xlsxNamed = !!ext && ext[0].toLowerCase() === '.xlsx';
    const what = ext ? ext[0].toLowerCase() : '.xls';
    const web = h.kind() === 'html';
    showNote(row, 0, {
      title: T(web ? '此 {ext} 实为网页表格' : '此 {ext} 实为 XML 表格', { ext: what }),
      html: web
        ? T(
            xlsxNamed
              ? '许多业务系统导出的 Excel 文件实为网页表格；已按表格解析，日期、金额与长编号均原样保留。保存时将存为 {xlsx}。'
              : '许多业务系统导出的 Excel 文件实为网页表格；已按表格解析，日期、金额与长编号均原样保留。保存时将另存为 {xlsx}，原文件保持不变。',
            { xlsx: '<b>.xlsx</b>' }
          )
        : T(
            xlsxNamed
              ? '此文件为 Excel 2003 XML 表格；已按表格打开，保存时将存为 {xlsx}。'
              : '此文件为 Excel 2003 XML 表格；已按表格打开，保存时将另存为 {xlsx}，原文件保持不变。',
            { xlsx: '<b>.xlsx</b>' }
          ),
      actions: [[T('知道了'), null]],
    });
  }

  return {
    /** Items for the file menu (cfg.fileItems). */
    menuItems: () => cmp.menuItems(),
    /** Anything changed the workbook (main.js afterChange). */
    changed: () => rec.changed(),
    /** Before a save, Save As or the question about unsaved work: back from a comparison to the workbook. */
    beforeSave: () => cmp.leave(),
    /** The work was saved. */
    saved: () => rec.saved(),
    /** The workbook is let go (closed or replaced); `discarded`: its unsaved work was thrown away. */
    closed(discarded) {
      cmp.leave(true);
      rec.closed(discarded);
    },
    opened,
    /** The program started without a file. */
    started: () => rec.started(),
    bigAsk,
    comparing: () => cmp.active(),
  };
}
