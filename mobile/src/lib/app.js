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

  const tauri = window.__TAURI__;
  const android = window.DotAnyAndroid;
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
    return new Promise((res) => { if (!android) return res(null); window.__dotanyFolder = (f) => res(f); android.pickFolder(); });
  }
  async function removeFolder(uri) {
    if (ios) { setIosFolders(iosFolders().filter((x) => x.uri !== uri)); await ask('removeFolder', { uri }); }
    else if (android) android.removeFolder(uri);
  }
  // every file in the chosen folders: [{ uri, name, size, modified, folder }]
  async function listFolders() {
    if (!folders().length) return [];
    if (ios) return ((await ask('listFolders')) || {}).files || [];
    return new Promise((res) => { if (!android) return res([]); window.__dotanyListed = (list) => res(list || []); android.listFolders(); });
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

  // ---- from page to page. Each page is its own document: what shows between them is the page colour, set on <html>
  //      here and on the web view itself, never the engine's white. The chosen appearance is set at the top of this
  //      file, before anything is drawn, and nothing eases its colours while a page first appears: only a later change
  //      of appearance does. This works the same in every web view (WebKit on iOS 17 has no transitions between
  //      documents), and the engine keeps the old page on screen until the new one has something to show.
  //
  //      Opening a file answers the tap at once: the screen fades to the page colour and a small blank page comes up
  //      and starts writing itself, line by line, on the page that was tapped. The file's page puts the same cover in
  //      place before its own markup, so it is in that page's first frame, and carries the writing on from where it was
  //      (the moment of the tap is passed along). The writing is CSS animation of transform and opacity only, which
  //      the compositor runs even while the page is busy reading and laying out the file. The top bar shows through
  //      once the page has filled it; when the page is ready, the small page grows into it and fades over --t-3 while
  //      the content fades in behind it, --t-1 later. The small page is seen for at least --t-2 + --t-1 from the tap,
  //      so it never flickers.
  //
  //      Every page builds its frame first and fills it once the file is read, marking its .phone `still` until then.
  //      Other pages (the list) stay hidden until drawn and then are simply there; until then the engine keeps the
  //      page before them on screen. With reduced motion nothing moves: pages simply appear once drawn ----
  const WAY = 'dotany.way', WAY_AT = 'dotany.way.at';
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let way = null, tapped = -1;
  try {
    way = sessionStorage.getItem(WAY); tapped = Date.now() - Number(sessionStorage.getItem(WAY_AT) || 0);
    sessionStorage.removeItem(WAY); sessionStorage.removeItem(WAY_AT);
  } catch { /* no storage: no motion */ }
  const html = document.documentElement;
  if (still || (way !== 'open' && way !== 'back')) way = null;
  // how long ago the file was tapped, when this page carries on what that page began
  const ago = way === 'open' && tapped >= 0 && tapped < 5000 ? tapped : 0;
  const filePage = !still && /\/view\/[^/]+\.html$/.test(location.pathname);
  // a page that is not a file's page is hidden until it has something worth showing
  if (!filePage) html.classList.add('way-wait');

  // the small page: 148 × 194, 22 px in from the top and 18 from the sides; a title stroke and eight lines, each
  // written in 260 ms, then a 520 ms pause and a 240 ms clearing before it starts again
  const W = 148, H = 194, LINE = 260, HOLD = 520, CLEAR = 240, BAR = 48, LIFT = 560;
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

  // every part of the cover starts with the tap: --way-ago moves its animations on by the time since then
  const wayCss = document.createElement('style');
  wayCss.textContent = `
html { background: var(--bg); }
html:not(.way-settled) body { transition: none !important; }
.way-wait body { opacity: 0; }
.way-load, .way-cap { position: fixed; z-index: 2147483000; left: 50%; width: min(100%, 430px); transform: translateX(-50%); pointer-events: none; }
.way-load { top: ${BAR}px; bottom: 0; }
.way-cap { top: 0; height: ${BAR}px; background: var(--bg); }
.way-load > * { position: absolute; }
.way-bg { inset: 0; background: var(--bg); }
.way-cap, .way-bg { animation: way-cover var(--t-1) var(--e-out) both; animation-delay: var(--way-ago); }
@keyframes way-cover { from { opacity: 0; } }
/* on a file's page the top band lifts by itself, run by the compositor, even if the page is still busy then */
.way-cap.way-lifts { animation: way-cover var(--t-1) var(--e-out) both, way-lift var(--t-1) var(--e-out) ${LIFT}ms forwards; animation-delay: var(--way-ago), ${LIFT}ms; }
@keyframes way-lift { to { opacity: 0; } }
.way-pg { left: calc(50% - ${W / 2}px); top: calc(50% - ${H / 2 + lift}px); width: ${W}px; height: ${H}px; }
.way-sh, .way-ln { position: absolute; inset: 0; border-radius: 12px; }
.way-sh { box-shadow: 0 0 0 1px color-mix(in srgb, var(--text) 9%, transparent), 0 18px 36px -18px color-mix(in srgb, #000 40%, transparent); }
.way-sh svg { display: block; fill: var(--tool); }
.way-ln i { position: absolute; left: 18px; height: 5px; border-radius: 3px; background: color-mix(in srgb, var(--text) 26%, var(--bg));
  transform-origin: 0 50%; transform: scaleX(0); animation: none ${CYCLE}ms linear infinite; animation-delay: var(--way-ago); }
.way-ln i:first-child { height: 10px; border-radius: 5px; background: var(--text); }
.way-ln u { position: absolute; left: 0; top: 0; width: 2px; height: 13px; margin: -6.5px 0 0 -1px; border-radius: 1px; background: var(--accent);
  animation: way-caret ${CYCLE}ms linear infinite, way-caret-on ${CYCLE}ms linear infinite; animation-delay: var(--way-ago); }
.way-load:not(.way-done) .way-pg { animation: way-sheet var(--t-1) var(--e-out) both; animation-delay: var(--way-ago); }
@keyframes way-sheet { from { opacity: 0; transform: scale(.94); } }
${keys}`;
  document.head.appendChild(wayCss);

  // the cover: the top band, and below it the page colour with the small page on it. The sheet is drawn as a picture
  // so the engine counts the cover as something to show and lets go of the page before it at once
  function cover(ms, to) {
    const top = document.createElement('div'), below = document.createElement('div');
    top.className = 'way-cap'; below.className = 'way-load';
    [top, below].forEach((e) => { e.setAttribute('aria-hidden', 'true'); e.style.setProperty('--way-ago', `${-Math.round(ms)}ms`); });
    below.innerHTML = `<div class="way-bg"></div><div class="way-pg"><div class="way-sh"><svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" rx="12"/></svg></div><div class="way-ln">`
      + widths.map((w, i) => `<i style="top:${i === 0 ? 22 : 48 + (i - 1) * 15}px;width:${(W - 36) * w / 100}px;animation-name:way-l${i}"></i>`).join('')
      + '<u></u></div></div>';
    to.append(top, below);
    return [top, below];
  }
  // a file's page: in front of everything the page will add; <body> does not exist yet, so it goes on <html>
  let cap = null, load = null;
  if (filePage) { [cap, load] = cover(ago, html); cap.classList.add('way-lifts'); }
  // once the page has been drawn, its colours may ease again (the appearance switch in settings)
  const settle = () => requestAnimationFrame(() => requestAnimationFrame(() => html.classList.add('way-settled')));
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', settle, { once: true }); else settle();

  {
    let done = false;
    const since = performance.now() - ago;
    const ease = 'cubic-bezier(.2,.7,.2,1)', T1 = 140, T3 = 420;
    const o = { easing: ease, fill: 'forwards' };
    // the top bar shows through once the page has put its name in it. Pages fill it when their type is ready, which
    // is when this is asked to run too (it is asked first, so it waits two frames for the page's own part). A page
    // that also loads a book's own typefaces, or is busy reading the file then, is not kept waiting: the band lifts
    // by itself LIFT ms after the page starts
    let shown = false;
    const showTop = () => {
      if (shown || !cap) return;
      shown = true;
      const from = Number(getComputedStyle(cap).opacity);
      cap.getAnimations().forEach((a) => a.cancel());
      cap.animate([{ opacity: from }, { opacity: 0 }], { ...o, duration: T1 * from }).finished.then(() => cap.remove(), () => cap.remove());
    };
    if (cap) document.fonts.ready.then(() => requestAnimationFrame(() => requestAnimationFrame(showTop)));
    // the page is ready: the small page opens out into it, or the page is simply there
    const finish = () => {
      if (done) return;
      done = true;
      if (!load) { requestAnimationFrame(() => html.classList.remove('way-wait')); return; }
      const grow = () => {
        showTop();
        load.classList.add('way-done');
        const [bg, pg] = load.children;
        // it grows from where it sits to the middle of the page, as big as the page's text
        pg.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: `translateY(${lift}px) scale(2.5, 3.6)` }], { ...o, duration: T3 });
        bg.animate([{ opacity: 1 }, { opacity: 0 }], { ...o, duration: T3, delay: T1 })
          .finished.then(() => load.remove(), () => load.remove());
      };
      // seen for at least --t-2 + --t-1 from the tap
      setTimeout(() => requestAnimationFrame(grow), Math.max(0, since + 380 - performance.now()));
    };
    const watch = () => {
      const phone = document.querySelector('.phone');
      // a page that reads its file before it builds its frame has none yet when its markup is in: wait for it
      if (!phone) {
        const look = new MutationObserver(() => { if (document.querySelector('.phone')) { look.disconnect(); watch(); } });
        look.observe(document.documentElement, { childList: true, subtree: true });
        return;
      }
      if (!phone.classList.contains('still')) { finish(); return; }
      const seen = new MutationObserver(() => { if (!phone.classList.contains('still')) { seen.disconnect(); finish(); } });
      seen.observe(phone, { attributes: true, attributeFilter: ['class'] });
    };
    if (document.readyState === 'loading') addEventListener('DOMContentLoaded', watch, { once: true }); else watch();
    // a page that takes long comes in as it is after a second and a half (this also covers the app being in the
    // background, when frames don't come); a file's page keeps writing until the file is read, up to fifteen seconds
    setTimeout(() => { if (!load && !done) { done = true; html.classList.remove('way-wait'); } }, 1500);
    setTimeout(showTop, LIFT + T1);
    setTimeout(finish, 15000);
  }

  let leaving = false, left = [];
  function go(url, w) {
    if (leaving) return;
    leaving = true;
    try { sessionStorage.setItem(WAY, w); } catch { /* the next page simply appears */ }
    if (w !== 'open' || still || !document.body) { location.href = url; return; }
    // the tap is answered here, at once; the file's page carries the small page on once it is drawn
    try { sessionStorage.setItem(WAY_AT, String(Date.now())); } catch { /* the next page starts the writing again */ }
    left = cover(0, document.body);
    requestAnimationFrame(() => setTimeout(() => { location.href = url; }, 0));
  }
  // a page shown again from the engine's back-forward cache can be left again, and is shown without the cover
  addEventListener('pageshow', (e) => { if (e.persisted) { leaving = false; left.forEach((x) => x.remove()); left = []; } });

  // opens a file in the page of its kind
  function open(path, name, extra = {}) {
    name = name || path.split(/[\\/]/).pop();
    remember({ path, name, folder: extra.folder || (/[\\/]Inbox[\\/]/.test(path) ? '下载' : 'DotAny'), size: extra.size || 0, uri: extra.uri });
    go(`${root}view/${kindOf(name)}.html?p=${encodeURIComponent(path)}&n=${encodeURIComponent(name)}`, 'open');
  }
  const back = () => go(root + 'index.html', 'back');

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
  const waiters = {};
  window.__dotanySaved = (ok) => { waiters.saved && waiters.saved(!!ok); waiters.saved = null; };
  window.__dotanyPicked = (f) => { waiters.picked && waiters.picked(f); waiters.picked = null; };
  const nameOf = (path) => path.split(/[\\/]/).pop();
  const share = (path = file && file.path) => { if (ios) ask('share', { path }); else if (android) android.share(path); };
  const saveTo = (path = file && file.path, name) => new Promise((res) => {
    if (ios) return ask('saveTo', { path, name: name || nameOf(path) }).then((r) => res(!!(r && r.ok)));
    if (!android) return res(false);
    waiters.saved = res; android.saveTo(path, name || nameOf(path));
  });
  // resolves true when the picture or video is in the phone's photos
  async function saveToPhotos(path = file && file.path, name) {
    if (ios) return !!((await ask('saveToPhotos', { path, name: name || nameOf(path) })) || {}).ok;
    return android ? !!android.saveToPhotos(path, name || nameOf(path)) : false;
  }
  const pickFile = () => new Promise((res) => {
    if (ios) return ask('pickFile').then((f) => res(f && f.path ? f : null));
    if (!android) return res(null);
    waiters.picked = res; android.pickFile();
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
    const bg = getComputedStyle(document.body).backgroundColor || getComputedStyle(document.documentElement).getPropertyValue('--bg');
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
    if (onBack && onBack()) return true;
    if (file) { back(); return true; }
    return false;
  };

  window.DotAny = {
    inApp, ios, file, KINDS, extOf, kindOf, url, readBytes, readText, decode, writeText, writeBytes, writePdf, readWord, writeWord, version, rename, remove, exists,
    folders, pickFolder, removeFolder, listFolders, copyOf, openUri, takeIncoming,
    recent, remember, forget, open, back, share, saveTo, saveToPhotos, pickFile, haptic, soundOn, dir, inbox, newDocument, sibling, info,
    bars, setBack: (fn) => { onBack = fn; },
  };
})();
