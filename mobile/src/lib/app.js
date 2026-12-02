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

  // ---- from page to page. Leaving, the page fades out over --t-1; then the next one comes in. Each page is its own
  //      document: what shows between them is the page colour, set on <html> here and on the web view itself, never
  //      the engine's white. The chosen appearance is set at the top of this file, before anything is drawn, and
  //      nothing eases its colours while a page first appears: only a later change of appearance does. This works the
  //      same in every web view (WebKit on iOS 17 has no transitions between documents).
  //
  //      Every page builds its frame first and fills it once the file is read, marking its .phone `still` until then.
  //      A file's page shows its top bar at once, so going back is always in reach, and covers the rest with a small
  //      blank page that writes itself line by line while the file is read. When the page is ready the small page
  //      grows into it and fades over --t-3 as the content shows through. It always stays at least --t-2 + --t-1, so
  //      it never flickers. Other pages (the list) stay hidden until drawn, then fade in over --t-2.
  //      With reduced motion nothing moves: pages simply appear once drawn ----
  const WAY = 'dotany.way';
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let way = null;
  try { way = sessionStorage.getItem(WAY); sessionStorage.removeItem(WAY); } catch { /* no storage: no motion */ }
  const html = document.documentElement;
  if (still || (way !== 'open' && way !== 'back')) way = null;
  const filePage = !still && /\/view\/[^/]+\.html$/.test(location.pathname);
  // every page is hidden until there is something worth showing
  html.classList.add('way-wait');
  const wayCss = document.createElement('style');
  wayCss.textContent = `
html { background: var(--bg); }
html:not(.way-settled) body { transition: none !important; }
.way-wait body { opacity: 0; }
.way-in body { animation: way-fade var(--t-2) var(--e-out) both; }
.way-in.way-file body { animation-duration: var(--t-1); }
.way-out body { animation: way-gone var(--t-1) var(--e-out) both; }
@keyframes way-fade { from { opacity: 0; } }
@keyframes way-gone { to { opacity: 0; } }
.way-load { position: absolute; z-index: 100; left: 0; right: 0; bottom: 0; top: calc(var(--safe-t, 0px) + 48px);
  display: grid; place-items: center; padding-bottom: 48px; background: var(--bg); pointer-events: none; }
.way-load i { position: relative; box-sizing: border-box; width: 148px; height: 194px; padding: 22px 18px; display: grid;
  align-content: start; gap: 10px; border-radius: 12px; background: var(--tool);
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--text) 9%, transparent), 0 18px 36px -18px color-mix(in srgb, #000 40%, transparent);
  animation: way-sheet var(--t-1) var(--e-out) both; }
.way-load b, .way-load s { display: block; height: 5px; border-radius: 3px; background: color-mix(in srgb, var(--text) 26%, var(--bg));
  transform-origin: 0 50%; transform: scaleX(0); text-decoration: none; }
.way-load b { height: 10px; margin-bottom: 6px; border-radius: 5px; width: 66%; background: var(--text); }
.way-load u { position: absolute; left: 0; top: 0; width: 2px; height: 13px; margin: -6.5px 0 0 -1px; border-radius: 1px; background: var(--accent); }
@keyframes way-sheet { from { opacity: 0; transform: scale(.94); } }`;
  document.head.appendChild(wayCss);
  // once the page has been drawn, its colours may ease again (the appearance switch in settings)
  const settle = () => requestAnimationFrame(() => requestAnimationFrame(() => html.classList.add('way-settled')));
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', settle, { once: true }); else settle();

  // the small page writing itself, one line every 260 ms with the caret at its tip, then clearing and starting again
  function writeOn(sheet) {
    const lines = [...sheet.querySelectorAll('b, s')], caret = sheet.querySelector('u');
    const per = 260, hold = 520, clear = 240, total = lines.length * per + hold + clear;
    const ease = (x) => 1 - Math.pow(1 - x, 2.2);
    let t0 = 0, raf = 0;
    const step = (now) => {
      if (!t0) t0 = now;
      const t = (now - t0) % total, k = Math.floor(t / per), gone = t > lines.length * per + hold;
      lines.forEach((l, i) => {
        l.style.transform = `scaleX(${i < k ? 1 : i === k ? ease((t - i * per) / per) : 0})`;
        l.style.opacity = gone ? String(1 - (t - lines.length * per - hold) / clear) : '1';
      });
      const at = Math.min(k, lines.length - 1), l = lines[at], p = k >= lines.length ? 1 : ease((t - at * per) / per);
      caret.style.left = l.offsetLeft + l.offsetWidth * p + 'px';
      caret.style.top = l.offsetTop + l.offsetHeight / 2 + 'px';
      caret.style.opacity = gone || (k >= lines.length && Math.floor(now / 530) % 2) ? '0' : '1';
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }

  {
    let shown = false, done = false, load = null, stop = null, since = 0;
    const show = () => {
      if (shown) return;
      shown = true;
      html.classList.remove('way-wait');
      if (way || load) html.classList.add('way-in');
    };
    // the page is ready: the small page grows into it, or the page simply comes in
    const finish = () => {
      if (done) return;
      done = true;
      if (!load) { requestAnimationFrame(show); return; }
      const wait = Math.max(0, since + 380 - performance.now());
      setTimeout(() => {
        if (stop) stop();
        const sheet = load.firstElementChild, ease = 'cubic-bezier(.2,.7,.2,1)';
        sheet.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(2.5, 3.6)' }], { duration: 420, easing: ease, fill: 'forwards' });
        load.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 420, delay: 120, easing: ease, fill: 'forwards' })
          .finished.then(() => load.remove(), () => load.remove());
      }, wait);
    };
    const watch = () => {
      const phone = document.querySelector('.phone');
      if (!phone || !phone.classList.contains('still')) { finish(); return; }
      if (filePage) {
        load = document.createElement('div');
        load.className = 'way-load';
        load.setAttribute('aria-hidden', 'true');
        load.innerHTML = `<i><b></b>${[100, 93, 100, 86, 97, 70, 100, 42].map((w) => `<s style="width:${w}%"></s>`).join('')}<u></u></i>`;
        phone.appendChild(load);
        html.classList.add('way-file');
        requestAnimationFrame(() => { since = performance.now(); show(); stop = writeOn(load.firstElementChild); });
      }
      const seen = new MutationObserver(() => { if (!phone.classList.contains('still')) { seen.disconnect(); finish(); } });
      seen.observe(phone, { attributes: true, attributeFilter: ['class'] });
    };
    if (document.readyState === 'loading') addEventListener('DOMContentLoaded', watch, { once: true }); else watch();
    // a page that is not a file's page and takes long comes in as it is after a second and a half (this also covers
    // the app being in the background, when frames don't come); a file's page keeps writing until the file is read,
    // and gives up after fifteen seconds
    setTimeout(() => { if (!load) show(); }, 1500);
    setTimeout(finish, 15000);
  }
  addEventListener('animationend', (e) => {
    if (e.target === document.body && e.animationName === 'way-fade') html.classList.remove('way-in', 'way-file');
  });

  let leaving = false;
  function go(url, w) {
    if (leaving) return;
    leaving = true;
    try { sessionStorage.setItem(WAY, w); } catch { /* the next page simply appears */ }
    if (still) { location.href = url; return; }
    html.classList.add('way-out');
    setTimeout(() => { location.href = url; }, 140);
  }
  // a page shown again from the engine's back-forward cache can be seen and left again
  addEventListener('pageshow', (e) => { if (e.persisted) { leaving = false; html.classList.remove('way-out'); } });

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
