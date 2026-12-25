// Files from outside: the drop sheet, and what a drop does.
// cfg read here:
// - drop(paths): every dropped path goes here, and the tool decides (shell.openFiles(paths) is the family's open: the
//   first here if the window holds nothing, each other in a window of its own).
// - dropLabel(): what the drop sheet says now (Release to add).
// - putIn(paths, after): files let go on this window's tab, or on its page after it came up through its tab, that go into
//   the file open here: below `after`, a part of the page, or where new things go. Without it they go to drop.
// - refuseDrop(): true while files are not to be taken, such as the tool's own files on their way out of the window
//   (Archive's drag out to Explorer, which passes over the window first): no sheet, and a drop does nothing.
import * as be from '../backend.js';
import { el } from '../shared.js';
import { T } from '../i18n.js';

/** Takes from ctx: cfg, openFiles. Gives dropView. */
export function fromOutside(ctx) {
  const { cfg } = ctx;
  // ---------- files from outside ----------
  const dropView = el('div', 'drop-view'),
    dropText = el('p', 'drop-text', '松开以打开文件');
  dropView.appendChild(dropText);
  document.body.appendChild(dropView);
  if (cfg.dropLabel) dropText.classList.add('dyn');
  const refused = () => !!(cfg.refuseDrop && cfg.refuseDrop());
  // beside other tabs it is the tabs' line that says what letting go does (tabs/tabs.js, `carried`)
  const tabs = window.__DOTANY_TABS__,
    held = (type, p) => (tabs && tabs.carried ? tabs.carried(type, p) : false);
  const takeIn = (paths, after) => {
    if (cfg.putIn) cfg.putIn(paths, after);
    else if (cfg.drop) cfg.drop(paths);
    else ctx.openFiles(paths);
  };
  if (tabs) tabs.give = (paths) => takeIn(paths);
  // the words are set as it comes: what a drop does can depend on what's open
  be.onWebview('tauri://drag-enter', (p) => {
    if (refused() || held('enter', p)) return;
    if (cfg.dropLabel) dropText.textContent = T(cfg.dropLabel());
    dropView.classList.add('on');
  });
  if (tabs)
    be.onWebview('tauri://drag-over', (p) => {
      if (!refused()) held('over', p);
    });
  be.onWebview('tauri://drag-leave', () => {
    held('leave');
    dropView.classList.remove('on');
  });
  be.onWebview('tauri://drag-drop', (p) => {
    dropView.classList.remove('on');
    if (refused()) return;
    const paths = (p && p.paths) || [],
      to = held('drop', p);
    if (to === true || !paths.length) return;
    if (to === 'open') ctx.openFiles(paths);
    else if (to) takeIn(paths, to.after);
    else if (cfg.drop) cfg.drop(paths);
    else ctx.openFiles(paths);
  });
  Object.assign(ctx, { dropView });
}
