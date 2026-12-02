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
  async function openUri(uri, name, folder, from) {
    const f = await copyOf(uri, name);
    if (!f) return false;
    open(f.path, f.name, { size: f.size, folder, uri, from });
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

  // ---- from page to page. The file's name leads: opening a file from the list, everything but its name fades
  //      (--t-1), the name stays where it was while the next page loads, then flies up into the top bar and grows into
  //      the page's title (--t-3) as the page rises in under it (--t-2, after --t-1). Going back, the title flies down
  //      into its row and the list settles in from above. Without a name to carry (a file picked from the system, a new
  //      document), the old page fades and the new one rises or settles the same way.
  //      Each page is its own document, so the old one is gone before the new one is drawn: the name crosses over as a
  //      copy laid on <html>, outside <body>, so the page can fade without it. What shows between pages is the page
  //      colour, set on <html> here and on the web view itself, never the engine's white. The chosen appearance is set
  //      at the top of this file, before anything is drawn, and nothing eases its colours while a page first appears:
  //      only a later change of appearance does. This works the same in every web view (WebKit on iOS 17 has no
  //      transitions between documents). With reduced motion, nothing moves ----
  const WAY = 'dotany.way', NAME = 'dotany.name';
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let way = null, came = null;
  try {
    way = sessionStorage.getItem(WAY); came = JSON.parse(sessionStorage.getItem(NAME) || 'null');
    sessionStorage.removeItem(WAY); sessionStorage.removeItem(NAME);
  } catch { /* no storage: no motion */ }
  const html = document.documentElement;
  if (still || (way !== 'open' && way !== 'back')) way = null;
  if (!way) came = null;
  if (way) html.classList.add(came ? 'way-hold' : 'way-in-' + way);
  const wayCss = document.createElement('style');
  wayCss.textContent = `
html { background: var(--bg); }
html:not(.way-settled) body { transition: none !important; }
.way-hold body { opacity: 0; }
.way-in-open body { animation: way-rise var(--t-2) var(--e-out) both; }
.way-in-back body { animation: way-settle var(--t-2) var(--e-out) both; }
.way-led body { animation-delay: var(--t-1); }
.way-out body { animation: way-fade var(--t-1) var(--e-out) both; pointer-events: none; }
.way-name { position: fixed; z-index: 2147483647; margin: 0; padding: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; transform-origin: 0 50%; pointer-events: none; }
@keyframes way-rise { from { opacity: 0; transform: translateY(16px); } }
@keyframes way-settle { from { opacity: 0; transform: translateY(-16px); } }
@keyframes way-fade { to { opacity: 0; } }
@media (prefers-reduced-motion: reduce) { .way-in-open body, .way-in-back body, .way-out body { animation: none; } .way-hold body { opacity: 1; } }`;
  document.head.appendChild(wayCss);
  // once the page has been drawn, its colours may ease again (the appearance switch in settings)
  const settle = () => requestAnimationFrame(() => requestAnimationFrame(() => html.classList.add('way-settled')));
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', settle, { once: true }); else settle();
  addEventListener('animationend', (e) => {
    if (e.target === document.body && /^way-(rise|settle)/.test(e.animationName)) html.classList.remove('way-in-open', 'way-in-back', 'way-led');
  });
  const token = (v) => getComputedStyle(html).getPropertyValue(v).trim();
  const ms = (v) => parseFloat(token(v)) || 0;

  // a copy of a name, drawn where the name was, in the type it was set in
  function nameCopy(n) {
    const g = document.createElement('div');
    g.className = 'way-name';
    g.textContent = n.text;
    Object.assign(g.style, {
      left: n.x + 'px', top: n.y + 'px', width: n.w + 'px', height: n.h + 'px', lineHeight: n.h + 'px',
      fontFamily: n.family, fontSize: n.size + 'px', fontWeight: n.weight, letterSpacing: n.spacing, color: n.color,
    });
    html.appendChild(g);
    return g;
  }
  function measure(el) {
    const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
    return { text: el.textContent, x: r.left, y: r.top, w: r.width, h: r.height, family: cs.fontFamily, size: parseFloat(cs.fontSize),
      weight: cs.fontWeight, spacing: cs.letterSpacing, color: cs.color };
  }
  // the name on this page that the carried one lands on: a file page's title, or the file's row in the list
  function landing() {
    const all = way === 'open'
      ? document.querySelectorAll('.top .fchip .name, .vtop .fchip .name, .fchip .name')
      : document.querySelectorAll('[data-name-of]');
    for (const el of all) {
      if (way === 'back' && el.dataset.nameOf !== came.path) continue;
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.bottom > 0 && r.top < innerHeight && el.textContent) return el;
    }
    return null;
  }
  if (came) {
    const g = nameCopy(came);
    const start = performance.now();
    const show = (led) => {
      html.classList.remove('way-hold');
      html.classList.add('way-in-' + way);
      if (led) html.classList.add('way-led');
    };
    const fly = () => {
      const to = landing();
      if (!to) {
        // the page may still be filling in its name or its list; past --t-2 the name fades where it is
        if (performance.now() - start < ms('--t-2')) { requestAnimationFrame(fly); return; }
        show(false);
        g.animate([{ opacity: 1 }, { opacity: 0 }], { duration: ms('--t-1'), easing: token('--e-out'), fill: 'forwards' }).onfinish = () => g.remove();
        return;
      }
      const n = measure(to), k = n.size / came.size;
      const dx = n.x - came.x, dy = n.y + n.h / 2 - (came.y + came.h / 2);
      to.style.visibility = 'hidden';
      show(true);
      g.animate([
        { transform: 'none', width: came.w + 'px', color: came.color },
        { transform: `translate(${dx}px, ${dy}px) scale(${k})`, width: n.w / k + 'px', color: n.color },
      ], { duration: ms('--t-3'), easing: token('--e-out'), fill: 'forwards' }).onfinish = () => {
        // the page's own name takes over in place
        to.style.visibility = '';
        const t = { duration: ms('--t-1'), easing: token('--e-out') };
        to.animate([{ opacity: 0 }, { opacity: 1 }], t);
        g.animate([{ opacity: 1 }, { opacity: 0 }], { ...t, fill: 'forwards' }).onfinish = () => g.remove();
      };
    };
    const ready = () => requestAnimationFrame(fly);
    if (document.readyState === 'loading') addEventListener('DOMContentLoaded', ready, { once: true }); else ready();
    // frames don't come while the app is in the background: the page never stays hidden waiting for them
    setTimeout(() => { if (html.classList.contains('way-hold')) { g.remove(); show(false); } }, 1000);
  }

  let leaving = false;
  // `from` is the name to carry over: the row's name opening a file, the title going back
  function go(url, w, from) {
    if (leaving) return;
    leaving = true;
    try { sessionStorage.setItem(WAY, w); } catch { /* the next page simply appears */ }
    if (still) { location.href = url; return; }
    html.classList.remove('way-in-open', 'way-in-back', 'way-led', 'way-hold');
    if (from && from.getBoundingClientRect().width > 0) {
      const n = { ...measure(from), path: w === 'back' ? file && file.path : null };
      try { sessionStorage.setItem(NAME, JSON.stringify(n)); } catch { /* no name to carry */ }
      nameCopy(n).dataset.left = '';
      from.style.visibility = 'hidden';
      from.dataset.wayHidden = '';
    }
    html.classList.add('way-out');
    setTimeout(() => { location.href = url; }, ms('--t-1'));
  }
  // a page shown again from the engine's back-forward cache comes back as it was before it left
  addEventListener('pageshow', (e) => {
    if (!e.persisted) return;
    leaving = false;
    html.classList.remove('way-out');
    document.querySelectorAll('.way-name[data-left]').forEach((g) => g.remove());
    document.querySelectorAll('[data-way-hidden]').forEach((el) => { el.style.visibility = ''; delete el.dataset.wayHidden; });
  });

  // opens a file in the page of its kind; `extra.from` is the name that was tapped, which leads the way
  function open(path, name, extra = {}) {
    name = name || path.split(/[\\/]/).pop();
    remember({ path, name, folder: extra.folder || (/[\\/]Inbox[\\/]/.test(path) ? '下载' : 'DotAny'), size: extra.size || 0, uri: extra.uri });
    go(`${root}view/${kindOf(name)}.html?p=${encodeURIComponent(path)}&n=${encodeURIComponent(name)}`, 'open', extra.from);
  }
  // back to Recent, the file's name going home to its row
  const back = () => {
    const title = [...document.querySelectorAll('.top .fchip .name, .vtop .fchip .name')].find((el) => el.getBoundingClientRect().width > 0);
    go(root + 'index.html', 'back', title);
  };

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
