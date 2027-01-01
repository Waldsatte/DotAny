// Cut, Copy, Paste, Undo and Redo for the right-click menu of a Word document's words. That menu is Text's own (links,
// footnotes, tracked changes), so the system's, which has these, never opens there.
import { undo, redo, undoDepth, redoDepth } from 'prosemirror-history';
import { invoke } from '@dotany/web/backend.js';
import { os, platform } from '@dotany/web/keys.js';
import { ICON } from './icons.js';

// a picture on the clipboard comes as one of these; the paste takes it as it takes a picture file
const PICTURES = ['image/png', 'image/jpeg', 'image/gif'];

/** What the system's clipboard holds, as a paste event would carry it; null when it is empty or may not be read. */
async function clipboardNow() {
  const data = new DataTransfer();
  try {
    // the HTML as it was copied, as Ctrl+V gets it: the browser's tidied copy loses Word's styles
    for (const item of await navigator.clipboard.read({ unsanitized: ['text/html'] }))
      for (const type of item.types) {
        if (type === 'text/html' || type === 'text/plain') data.setData(type, await (await item.getType(type)).text());
        else if (PICTURES.includes(type))
          data.items.add(new File([await item.getType(type)], 'image.' + type.slice(6), { type }));
      }
  } catch {
    return null;
  }
  return data.types.length ? data : null;
}

async function paste(view) {
  view.focus();
  // on the Mac a page that reads the clipboard is stopped by the system's own Paste button, so the Edit menu's Paste does it
  if (platform === 'mac') {
    await invoke('paste_here');
    return;
  }
  const data = await clipboardNow();
  // the same event as Ctrl+V, so what a paste may bring in is decided in one place
  if (data)
    view.dom.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
}

/**
 * The top of the menu: `items`, one row of icons and a separator, and `run(value)`, which does what one of them says and
 * answers whether it was one of them. The row always holds the same five in the same places; what can't be done now is
 * greyed.
 */
export function clipRow(view) {
  const some = !view.state.selection.empty,
    can = view.editable;
  const command = (name) => () => {
    view.focus();
    document.execCommand(name);
  };
  const row = [
    { value: 'cut', icon: ICON.cut, label: '剪切', hint: '{Mod+X}', off: !some || !can, run: command('cut') },
    {
      value: 'copy',
      icon: ICON.copy,
      label: os({ windows: '复制', mac: '拷贝' }),
      hint: '{Mod+C}',
      off: !some,
      run: command('copy'),
    },
    { value: 'paste', icon: ICON.paste, label: '粘贴', hint: '{Mod+V}', off: !can, run: () => paste(view) },
    { sep: true },
    {
      value: 'undo',
      icon: ICON.undo,
      label: '撤销',
      hint: '{Mod+Z}',
      off: !can || !undoDepth(view.state),
      run: () => undo(view.state, view.dispatch),
    },
    {
      value: 'redo',
      icon: ICON.redo,
      label: '重做',
      hint: '{Mod+Y}',
      off: !can || !redoDepth(view.state),
      run: () => redo(view.state, view.dispatch),
    },
  ];
  return {
    items: [{ row }, { sep: true }],
    run(value) {
      const it = row.find((x) => !x.sep && x.value === value);
      if (it) it.run();
      return !!it;
    },
  };
}
