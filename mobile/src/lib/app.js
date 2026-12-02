// What every page of the phone app shares: which file is open, reading and writing it, the recent list, and the ways out
// to the system (share, save to, photos, the motor). On the phone this talks to Tauri (window.__TAURI__) and to the
// phone's own side: on Android window.DotAnyAndroid (MainActivity.kt, answers at once), on iPhone the Swift plugin in
// ios-bridge/ (through Tauri, answers later). In a desktop browser, for working on the pages, files are plain URLs and
// nothing is written.
(() => {
  // the appearance chosen in settings holds on every page: light, dark, or the phone's own (no data-theme)
  try {
    const look = localStorage.getItem('dotany.look');
    if (look === 'light' || look === 'dark') document.documentElement.dataset.theme = look;
  } catch { /* no storage: follow the phone */ }

  // a file's page opened from the list lives in a layer over it (a frame of the same app). The list's window is then
  // the host: the phone's own side talks to it, and the layer reaches the phone through it
  const host = (() => { try { return window.parent !== window && window.parent.__dotanyShell ? window.parent : window; } catch { return window; } })();
  const layer = host !== window;
  const tauri = host.__TAURI__;
  const android = host.DotAnyAndroid;
  const inApp = !!tauri;
  // Tauri on a phone that is not Android is the iPhone
  const ios = inApp && !android;
  const call = (method, args = {}) => tauri.core.invoke('plugin:dotany|native', { method, args });
  const ask = async (method, args) => { try { return await call(method, args); } catch (e) { console.warn(method, e); return null; } };
  const KEY = 'dotany.recent';

  // the kinds of file and the page that shows each
  const KINDS = {
    text: ['txt', 'md', 'markdown', 'log', 'json', 'jsonc', 'yaml', 'yml', 'toml', 'ini', 'xml', 'html', 'htm', 'css', 'js', 'mjs', 'ts', 'tsx', 'jsx', 'py', 'rs', 'go', 'java', 'kt', 'c', 'h', 'cpp', 'hpp', 'cs', 'sh', 'bat', 'ps1', 'srt', 'vtt', 'ass', 'ssa', 'nfo', 'docx', 'doc', 'rtf', 'odt', 'conf', 'cfg', 'sql', 'lua', 'rb', 'php', 'swift'],
    pdf: ['pdf'],
    image: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'svg', 'bmp', 'ico', 'tif', 'tiff', 'heic', 'heif', 'avif'],
    video: ['mp4', 'm4v', 'mov', 'webm', 'mkv', '3gp'],
    audio: ['mp3', 'm4a', 'aac', 'flac', 'wav', 'ogg', 'oga', 'opus', 'aiff', 'aif'],
    archive: ['zip', '7z', 'rar', 'tar', 'gz', 'tgz', 'bz2', 'xz'],
    sheets: ['xlsx', 'xlsm', 'xls', 'ods', 'csv', 'tsv'],
    slides: ['pptx', 'ppsx', 'potx', 'pptm'],
    books: ['epub', 'mobi', 'fb2', 'cbz', 'djvu'],
    model: ['glb', 'gltf', 'obj', 'stl', 'fbx', '3mf'],
  };
  const extOf = (name) => (/\.([^.\/]+)$/.exec(name || '') || [])[1]?.toLowerCase() || '';
  const kindOf = (name) => Object.keys(KINDS).find((k) => KINDS[k].includes(extOf(name))) || 'text';

  // where this page is: the root holds index.html, the kinds live in view/
  const here = location.pathname.replace(/[^/]*$/, '');
  const root = /\/view\/$/.test(here) ? here.replace(/view\/$/, '') : here;

  const q = new URLSearchParams(location.search);
  const file = q.get('p') ? { path: q.get('p'), name: q.get('n') || q.get('p').split(/[\\/]/).pop() } : null;
  if (file) { file.ext = extOf(file.name); file.kind = kindOf(file.name); }

  const url = (path) => (inApp ? tauri.core.convertFileSrc(path) : path);
  const invoke = (cmd, args) => (inApp ? tauri.core.invoke(cmd, args) : Promise.resolve(null));
  // the app's version as the installed package reports it (outside the app there is none)
  const version = () => invoke('plugin:app|version').catch(() => null);

  async function readBytes(path = file && file.path) {
    const r = await fetch(url(path));
    if (!r.ok) throw new Error('cannot read ' + path);
    return r.arrayBuffer();
  }
  // text in whatever encoding it came in: UTF-8 (with or without a BOM), UTF-16 by its BOM, else GB18030 when UTF-8 fails
  function decode(buf) {
    const b = new Uint8Array(buf);
    if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b.subarray(2));
    if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b.subarray(2));
    try { return new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { /* not UTF-8 */ }
    try { return new TextDecoder('gb18030').decode(b); } catch { return new TextDecoder().decode(b); }
  }
  const readText = async (path) => decode(await readBytes(path));

  function toBase64(u8) {
    let s = '';
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s);
  }
  // a file opened from a chosen folder (or from an app that lets DotAny write) is a copy tied to its document: what is
  // written to the copy goes back to the document too
  async function syncBack(path) {
    if (ios) return !!((await ask('syncBack', { path })) || {}).ok;
    try { return !!(android && android.syncBack && android.syncBack(path)); } catch { return false; }
  }
  async function writeText(text, path = file && file.path) { await invoke('write_text', { path, text }); await syncBack(path); touch(path); }
  async function writeBytes(data, path = file && file.path) {
    const u8 = data instanceof Uint8Array ? data : new Uint8Array(data instanceof Blob ? await data.arrayBuffer() : data);
    await invoke('write_base64', { path, data: toBase64(u8) });
    await syncBack(path);
    touch(path);
  }
  // a PDF's marks written into it on the app's side (src-tauri/src/pdf.rs, the PDF tool's own writer), then handed back
  // to where the file came from. `plan` is that writer's plan; `session` names this opening of the page, so every save
  // starts again from the file as it was opened. Rejects with "damaged" when the file can't be read as a PDF again
  async function writePdf(plan, session, path = file && file.path) {
    if (!inApp) return;
    await invoke('pdf_save', { path, session, plan: JSON.stringify(plan) });
    await syncBack(path);
    touch(path);
  }

  // A Word file as the desktop's Text reads it: its blocks (paragraphs, pictures, tables and what can only be kept) and
  // its pictures as data URLs. Rejects with "not docx" when the bytes aren't a Word package
  async function readWord(session, path = file && file.path) {
    return invoke('word_open', { path, session });
  }
  // The blocks written back by the same library: a block given back unchanged keeps the file's own bytes. Answers the
  // numbers new lists were given, as [key, number] pairs
  async function writeWord(blocks, session, path = file && file.path) {
    const assigned = await invoke('word_save', { path, session, blocks });
    await syncBack(path);
    touch(path);
    return assigned;
  }

  // ---- folders chosen to show on Recent ----
  // on iPhone the list is also kept here, so that it can be read at once as on Android
  const FOLDERS = 'dotany.folders';
  const iosFolders = () => { try { return JSON.parse(localStorage.getItem(FOLDERS) || '[]'); } catch { return []; } };
  const setIosFolders = (list) => { try { localStorage.setItem(FOLDERS, JSON.stringify(list)); } catch { /* full */ } };
  const folders = () => { if (ios) return iosFolders(); try { return JSON.parse((android && android.folders()) || '[]'); } catch { return []; } };
  async function pickFolder() {
    if (ios) {
      const f = await ask('pickFolder');
      if (f && f.uri) setIosFolders([...iosFolders().filter((x) => x.uri !== f.uri), f]);
      return f && f.uri ? f : null;
    }
    return new Promise((res) => { if (!android) return res(null); host.__dotanyFolder = (f) => res(f); android.pickFolder(); });
  }
  async function removeFolder(uri) {
    if (ios) { setIosFolders(iosFolders().filter((x) => x.uri !== uri)); await ask('removeFolder', { uri }); }
    else if (android) android.removeFolder(uri);
  }
  // every file in the chosen folders: [{ uri, name, size, modified, folder }]
  async function listFolders() {
    if (!folders().length) return [];
    if (ios) return ((await ask('listFolders')) || {}).files || [];
    return new Promise((res) => { if (!android) return res([]); host.__dotanyListed = (list) => res(list || []); android.listFolders(); });
  }
  // a fresh copy of a file from a chosen folder, tied to its document: { path, name, size }, or null
  async function copyOf(uri, name) {
    if (ios) { const f = await ask('openUri', { uri, name }); return f && f.path ? f : null; }
    try { return JSON.parse(android.openUri(uri, name)); } catch { return null; }
  }
  // opens a file from a chosen folder
  async function openUri(uri, name, folder) {
    const f = await copyOf(uri, name);
    if (!f) return false;
    open(f.path, f.name, { size: f.size, folder, uri });
    return true;
  }
  // files opened with DotAny from another app, or shared to it, that no page has taken yet: [{ path, name, size }]
  async function takeIncoming() {
    if (ios) return ((await ask('takeIncoming')) || {}).files || [];
    try { return JSON.parse((android && android.takeIncoming()) || '[]'); } catch { return []; }
  }

  // ---- the recent list: every file opened in DotAny, newest first ----
  const recent = () => { try { return JSON.parse(localStorage.getItem(KEY) || '[]'); } catch { return []; } };
  const saveRecent = (list) => { try { localStorage.setItem(KEY, JSON.stringify(list.slice(0, 200))); } catch { /* full */ } };
  function remember(entry) {
    const list = recent().filter((e) => e.path !== entry.path);
    list.unshift({ ...entry, kind: kindOf(entry.name), ext: extOf(entry.name), time: Date.now() });
    saveRecent(list);
  }
  function forget(path) { saveRecent(recent().filter((e) => e.path !== path)); }
  function touch(path) {
    const list = recent(), e = list.find((x) => x.path === path);
    if (e) { e.time = Date.now(); saveRecent([e, ...list.filter((x) => x !== e)]); }
  }

  // ---- from page to page. The list stays open the whole time: a file's page is opened in a layer over it (a frame of
  //      the same app) that slides in from the right over --t-3 while the list steps back a little, and going back
  //      slides it away again, onto the list as it was. The slide starts once the page has its frame, so its top bar
  //      comes in with it. The file is read while the layer slides, so a small file is there by the time it stops.
  //      Until the page has its file on screen, the space under its top bar is covered in the page's colour, so
  //      nothing half-drawn shows; the cover goes over --t-1 when it is. A file that takes longer than SLOW gets the
  //      small blank page that writes itself, line by line, on that cover, seen for at least --t-2 + --t-1 once it is
  //      there. Its writing is CSS animation of transform and opacity only, which the compositor runs even while the
  //      page is busy reading.
  //
  //      Every page builds its frame first and fills it once the file is read, marking its .phone `still` until then.
  //      A page opened on its own (the list when the app starts) stays hidden until drawn and then is simply there.
  //      The chosen appearance is set at the top of this file, before anything is drawn, and nothing eases its colours
  //      while a page first appears: only a later change of appearance does. With reduced motion nothing slides ----
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const html = document.documentElement;
  const isList = !layer && !file;
  if (!layer) html.classList.add('way-wait');
  const ease = 'cubic-bezier(.2,.7,.2,1)', T1 = 140, T2 = 240, T3 = 420, SLOW = 1000, SETTLE = 150, BAR = 48;

  // the small page: 148 × 194, 22 px in from the top and 18 from the sides; a title stroke and eight lines, each
  // written in 260 ms, then a 520 ms pause and a 240 ms clearing before it starts again
  const W = 148, H = 194, LINE = 260, HOLD = 520, CLEAR = 240;
  const widths = [66, 100, 93, 100, 86, 97, 70, 100, 42];
  const CYCLE = widths.length * LINE + HOLD + CLEAR;
  const pc = (ms) => (ms / CYCLE * 100).toFixed(3) + '%';
  const mid = (i) => (i === 0 ? 27 : 48 + (i - 1) * 15 + 2.5); // where each stroke's middle sits
  let keys = '';
  widths.forEach((w, i) => {
    const a = i * LINE, z = a + LINE, gone = widths.length * LINE + HOLD;
    keys += `@keyframes way-l${i} { 0%, ${pc(a)} { transform: scaleX(0); animation-timing-function: var(--e-out); } ${pc(z)}, ${pc(gone)} { transform: none; opacity: 1; } 100% { transform: none; opacity: 0; } }\n`;
  });
  // the caret rides the tip of the stroke being written, waits through the pause, and is gone while the page clears
  let caret = '';
  widths.forEach((w, i) => {
    const a = i * LINE, z = a + LINE - 1, x = 18 + (W - 36) * w / 100;
    caret += `${pc(a)} { transform: translate(18px, ${mid(i)}px); animation-timing-function: var(--e-out); } ${pc(z)} { transform: translate(${x.toFixed(1)}px, ${mid(i)}px); animation-timing-function: steps(1, end); } `;
  });
  const end = widths.length * LINE, x8 = 18 + (W - 36) * widths[8] / 100;
  keys += `@keyframes way-caret { ${caret}${pc(end)}, 100% { transform: translate(${x8.toFixed(1)}px, ${mid(8)}px); } }\n`;
  keys += `@keyframes way-caret-on { 0%, ${pc(end + 260)} { opacity: 1; } ${pc(end + 261)}, 100% { opacity: 0; } }\n`;
  const lift = 24; // the small page sits a little above the middle of the space it covers

  const wayCss = document.createElement('style');
  wayCss.textContent = `
html { background: var(--bg); }
html:not(.way-settled) body { transition: none !important; }
.way-wait body { opacity: 0; }
.way-lay { position: fixed; z-index: 2147483000; inset: 0; background: var(--bg); box-shadow: 0 0 56px color-mix(in srgb, #000 12%, transparent); }
.way-lay iframe { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; background: transparent; }
.way-load { position: absolute; top: ${BAR}px; bottom: 0; left: 50%; width: min(100%, 430px); transform: translateX(-50%); pointer-events: none; background: var(--way-bg, var(--bg)); }
.way-pg { position: absolute; left: calc(50% - ${W / 2}px); top: calc(50% - ${H / 2 + lift}px); width: ${W}px; height: ${H}px;
  animation: way-sheet var(--t-1) var(--e-out) ${SLOW}ms both; }
.way-done .way-pg { visibility: hidden; }
@keyframes way-sheet { from { opacity: 0; transform: scale(.94); } to { opacity: 1; transform: none; } }
.way-sh, .way-ln { position: absolute; inset: 0; border-radius: 12px; }
.way-sh { background: var(--tool); box-shadow: 0 0 0 1px color-mix(in srgb, var(--text) 9%, transparent), 0 18px 36px -18px color-mix(in srgb, #000 40%, transparent); }
.way-ln i { position: absolute; left: 18px; height: 5px; border-radius: 3px; background: color-mix(in srgb, var(--text) 26%, var(--bg));
  transform-origin: 0 50%; transform: scaleX(0); animation: none ${CYCLE}ms linear ${SLOW}ms infinite; }
.way-ln i:first-child { height: 10px; border-radius: 5px; background: var(--text); }
.way-ln u { position: absolute; left: 0; top: 0; width: 2px; height: 13px; margin: -6.5px 0 0 -1px; border-radius: 1px; background: var(--accent);
  animation: way-caret ${CYCLE}ms linear ${SLOW}ms infinite, way-caret-on ${CYCLE}ms linear ${SLOW}ms infinite; }
${keys}`;
  document.head.appendChild(wayCss);

  // once the page has been drawn, its colours may ease again (the appearance switch in settings)
  const settle = () => requestAnimationFrame(() => requestAnimationFrame(() => html.classList.add('way-settled')));
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', settle, { once: true }); else settle();

  // the page is ready once its .phone is no longer `still`. A page that reads its file before it builds its frame has
  // no .phone yet when its markup is in: that is waited for too
  function whenDrawn(cb) {
    let done = false;
    const once = () => { if (!done) { done = true; cb(); } };
    const watch = () => {
      const phone = document.querySelector('.phone');
      if (!phone) {
        const look = new MutationObserver(() => { if (document.querySelector('.phone')) { look.disconnect(); watch(); } });
        look.observe(html, { childList: true, subtree: true });
        return;
      }
      if (!phone.classList.contains('still')) { once(); return; }
      const seen = new MutationObserver(() => { if (!phone.classList.contains('still')) { seen.disconnect(); once(); } });
      seen.observe(phone, { attributes: true, attributeFilter: ['class'] });
    };
    if (document.readyState === 'loading') addEventListener('DOMContentLoaded', watch, { once: true }); else watch();
    return once;
  }
  if (layer) {
    // in the layer: the list is told, and lifts the cover
    const told = whenDrawn(() => { try { host.__dotanyShell.ready(window); } catch { /* the layer is already gone */ } });
    setTimeout(told, 15000);
    addEventListener('DOMContentLoaded', () => { try { host.__dotanyShell.tint(window); } catch { /* gone */ } }, { once: true });
  } else {
    // on its own: shown once drawn, or after a second and a half as it is (this also covers the app being in the
    // background, when frames don't come)
    const shown = whenDrawn(() => requestAnimationFrame(() => html.classList.remove('way-wait')));
    setTimeout(() => { shown(); html.classList.remove('way-wait'); }, 1500);
  }

  // ---- the list: the layer it opens files in. Each slide leaves its end written on the element itself: an animation
  //      that held its end instead could stay on the element in this engine after being cancelled ----
  let lay = null, busy = false;
  function slide(el, from, to, done) {
    el.style.transform = to === 'none' ? '' : to;
    if (still) { if (done) done(); return; }
    el.animate([{ transform: from }, { transform: to }], { duration: T3, easing: ease }).finished.then(done || null, done || null);
  }
  function openLayer(url) {
    if (busy) return;
    if (lay) { lay.frame.src = url; return; }
    busy = true;
    const box = document.createElement('div'), frame = document.createElement('iframe'), load = document.createElement('div');
    box.className = 'way-lay';
    box.style.transform = 'translateX(100%)';
    frame.setAttribute('allow', 'fullscreen; autoplay; clipboard-read; clipboard-write');
    frame.setAttribute('allowfullscreen', '');
    load.className = 'way-load';
    load.setAttribute('aria-hidden', 'true');
    load.innerHTML = '<div class="way-pg"><div class="way-sh"></div><div class="way-ln">'
      + widths.map((w, i) => `<i style="top:${i === 0 ? 22 : 48 + (i - 1) * 15}px;width:${(W - 36) * w / 100}px;animation-name:way-l${i}"></i>`).join('')
      + '<u></u></div></div>';
    box.append(frame, load);
    // the small page comes up by itself, by CSS, SLOW after this: a page busy reading its file runs no timers then
    const me = lay = { box, frame, load, ready: false, at: performance.now(), start: null };
    frame.src = url;
    html.appendChild(box);
    document.body.inert = true;
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    // it slides once the page has its frame (its top bar comes in with it), and never later than SETTLE after the tap
    let started = false;
    me.start = () => {
      if (started || lay !== me) return;
      started = true;
      slide(document.body, 'none', 'translateX(-24%)');
      slide(box, 'translateX(100%)', 'none', () => { busy = false; });
    };
    setTimeout(me.start, SETTLE);
  }
  function closeLayer() {
    if (!lay) return;
    const me = lay;
    lay = null;
    busy = true;
    document.body.inert = false;
    slide(document.body, 'translateX(-24%)', 'none');
    slide(me.box, 'none', 'translateX(100%)', () => {
      me.box.remove();
      busy = false;
      const ph = document.querySelector('.phone');
      if (ph && ph.refresh) ph.refresh();
    });
    bars();
  }
  // the colour of what fills a page: the first thing behind the middle of the screen that is not see-through
  function groundOf(win) {
    const d = win.document, mid = d.elementFromPoint(win.innerWidth / 2, win.innerHeight / 2);
    // only something that fills the screen counts: a slide or a picture in the middle is not the page's ground
    for (let e = mid; e; e = e.parentElement) {
      const r = e.getBoundingClientRect();
      if (r.width < win.innerWidth * .9 || r.height < win.innerHeight * .5) continue;
      const c = win.getComputedStyle(e).backgroundColor;
      if (c && c !== 'transparent' && !/rgba\(.*,\s*0\)$/.test(c)) return c;
    }
    return win.getComputedStyle(d.documentElement).backgroundColor;
  }
  if (isList) {
    window.__dotanyShell = {
      ready(win) {
        if (!lay || lay.frame.contentWindow !== win || lay.ready) return;
        const me = lay;
        me.ready = true;
        const load = me.load;
        if (still) { load.remove(); return; }
        // the small page, once it has come up, stays --t-2 + --t-1 so it never flickers; before then it never comes
        const since = performance.now() - me.at;
        if (since < SLOW) load.classList.add('way-done');
        const wait = since < SLOW ? 0 : Math.max(0, SLOW + T2 + T1 - since);
        setTimeout(() => load.animate([{ opacity: 1 }, { opacity: 0 }], { duration: T1, easing: ease, fill: 'forwards' }).finished.then(() => load.remove(), () => load.remove()), wait);
      },
      // the cover takes the colour the page has under its top bar (a player is dark whatever the theme)
      tint(win) {
        if (!lay || lay.frame.contentWindow !== win) return;
        try { lay.load.style.setProperty('--way-bg', groundOf(win)); } catch { /* unknown */ }
        requestAnimationFrame(lay.start);
      },
      open: openLayer,
      close: closeLayer,
      back() { if (!lay) return false; try { const w = lay.frame.contentWindow; if (w && w.__dotanyBack) return w.__dotanyBack(); } catch { /* gone */ } closeLayer(); return true; },
    };
  }

  // a file opened from the list slides in over it; one opened from a file's page takes that page's place
  function go(url) {
    if (isList && !still) openLayer(url);
    else location.href = url;
  }

  // opens a file in the page of its kind
  function open(path, name, extra = {}) {
    name = name || path.split(/[\\/]/).pop();
    remember({ path, name, folder: extra.folder || (/[\\/]Inbox[\\/]/.test(path) ? '下载' : 'DotAny'), size: extra.size || 0, uri: extra.uri });
    go(`${root}view/${kindOf(name)}.html?p=${encodeURIComponent(path)}&n=${encodeURIComponent(name)}`);
  }
  // back to the list: the layer slides away; a file's page opened on its own goes to the list
  const back = () => { if (layer) host.__dotanyShell.close(); else location.href = root + 'index.html'; };

  // renames the open file, or another one (a picture swiped to, the song now playing) when its path is given
  async function rename(newName, path = file && file.path) {
    const oldName = path && path.split(/[\\/]/).pop();
    if (!path || !newName || newName === oldName) return path;
    const to = await invoke('rename_file', { path, name: newName });
    if (!to) return path;
    if (ios) await ask('relink', { from: path, to, name: newName });
    else try { android && android.relink && android.relink(path, to, newName); } catch { /* the copy is renamed either way */ }
    const list = recent();
    list.forEach((e) => { if (e.path === path) { e.path = to; e.name = newName; } });
    saveRecent(list);
    if (file && file.path === path) {
      file.path = to; file.name = newName;
      history.replaceState(null, '', `?p=${encodeURIComponent(to)}&n=${encodeURIComponent(newName)}`);
    }
    return to;
  }
  // whether a file is there, without reading it
  const exists = async (path) => { if (!inApp) { try { return (await fetch(url(path), { method: 'HEAD' })).ok; } catch { return false; } } try { await invoke('file_info', { path }); return true; } catch { return false; } };

  // the system's ways out. Each resolves when the system is done, true if something was written
  const nameOf = (path) => path.split(/[\\/]/).pop();
  const share = (path = file && file.path) => { if (ios) ask('share', { path }); else if (android) android.share(path); };
  const saveTo = (path = file && file.path, name) => new Promise((res) => {
    if (ios) return ask('saveTo', { path, name: name || nameOf(path) }).then((r) => res(!!(r && r.ok)));
    if (!android) return res(false);
    host.__dotanySaved = (ok) => res(!!ok); android.saveTo(path, name || nameOf(path));
  });
  // resolves true when the picture or video is in the phone's photos
  async function saveToPhotos(path = file && file.path, name) {
    if (ios) return !!((await ask('saveToPhotos', { path, name: name || nameOf(path) })) || {}).ok;
    return android ? !!android.saveToPhotos(path, name || nameOf(path)) : false;
  }
  const pickFile = () => new Promise((res) => {
    if (ios) return ask('pickFile').then((f) => res(f && f.path ? f : null));
    if (!android) return res(null);
    host.__dotanyPicked = (f) => res(f); android.pickFile();
  });
  // the tik's sound can be turned off in settings; the light tap of the motor stays with it
  const soundOn = () => { try { return localStorage.getItem('dotany.tik') !== 'off'; } catch { return true; } };
  const haptic = () => { if (ios) ask('haptic'); else try { android && android.haptic(); } catch { /* no motor */ } };
  // DotAny's own folder. On iPhone it is the app's Documents, whose path (and that of everything the app keeps) changes
  // when the app is updated: it is asked for again on every page, and the recent list follows it when it has moved
  const DIR = 'dotany.dir';
  const dir = () => (ios ? localStorage.getItem(DIR) || '' : android ? android.dir() : '/dev/samples');
  if (ios) {
    ask('dir').then((r) => {
      const now = r && r.path, was = localStorage.getItem(DIR);
      if (!now) return;
      // the app's container is the folder above Documents; a path inside the old one moves into the new one
      const box = (p) => p.replace(/\/Documents\/?$/, '/');
      if (was && was !== now) {
        const from = box(was), to = box(now);
        saveRecent(recent().map((e) => (e.path && e.path.startsWith(from) ? { ...e, path: to + e.path.slice(from.length) } : e)));
      }
      try { localStorage.setItem(DIR, now); } catch { /* full */ }
    });
  }
  // where files that came in (and files taken out of an archive) go: Android keeps them in DotAny's Inbox; on iPhone
  // Documents/Inbox belongs to the system (an app may not write there), so they go into Documents itself
  const inbox = () => (ios ? dir() : dir() + '/Inbox');
  const newDocument = async () => invoke('new_document', { dir: dir() });
  const remove = async (path) => { await invoke('delete_file', { path }); forget(path); };
  // a file the app writes beside the open one (save as, a picture of a page, a file taken out of an archive)
  const sibling = (name) => (file ? file.path.replace(/[^\\/]+$/, '') : dir() + '/') + name;
  async function info(path = file && file.path) { return (await invoke('file_info', { path })) || { size: 0, modified: 0 }; }

  // the system bars take the page's ground colour
  function bars() {
    if (!android && !ios) return;
    // a file's page takes the colour of what fills it (a player is dark on a light page); the list, its own
    const bg = (file ? groundOf(window) : getComputedStyle(document.body).backgroundColor) || getComputedStyle(document.documentElement).getPropertyValue('--bg');
    const m = /(\d+),\s*(\d+),\s*(\d+)/.exec(bg);
    if (!m) return;
    const [r, g, b] = m.slice(1).map(Number);
    if (ios) { ask('setBars', { color: '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join(''), dark: (r * 299 + g * 587 + b * 114) / 1000 < 128 }); return; }
    android.setBars('#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join(''), (r * 299 + g * 587 + b * 114) / 1000 < 128);
  }
  // as soon as the page exists (the web view behind it takes this colour too), and again once everything has loaded
  addEventListener('DOMContentLoaded', bars);
  addEventListener('load', () => { bars(); setTimeout(bars, 300); });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => setTimeout(bars, 50));

  // a page's screen.orientation.lock / unlock turns the real phone: the WebView alone refuses them
  const turn = (o) => { if (ios) ask('setOrientation', { o }); else try { android && android.setOrientation && android.setOrientation(o); } catch { /* none */ } };
  if ((ios || (android && android.setOrientation)) && window.screen && screen.orientation) {
    try {
      screen.orientation.lock = (o) => { turn(/landscape/.test(o) ? 'landscape' : /portrait/.test(o) ? 'portrait' : 'auto'); return Promise.resolve(); };
      screen.orientation.unlock = () => turn('auto');
    } catch { /* read-only here: pages fall back to asking to turn the phone */ }
  }
  // leaving a page gives the phone's turning back to the sensor
  addEventListener('pagehide', () => turn('auto'));

  // the system's back: a page may close what is open first (onBack returns true); otherwise viewers go back to Recent
  let onBack = null;
  window.__dotanyBack = () => {
    if (window.__dotanyShell && window.__dotanyShell.back()) return true;
    if (onBack && onBack()) return true;
    if (file) { back(); return true; }
    return false;
  };

  window.DotAny = {
    inApp, ios, file, KINDS, extOf, kindOf, url, readBytes, readText, decode, writeText, writeBytes, writePdf, readWord, writeWord, version, rename, remove, exists,
    folders, pickFolder, removeFolder, listFolders, copyOf, openUri, takeIncoming,
    recent, remember, forget, open, back, share, saveTo, saveToPhotos, pickFile, haptic, soundOn, dir, inbox, newDocument, sibling, info,
    bars, setBack: (fn) => { onBack = fn; }, layer,
  };
})();
