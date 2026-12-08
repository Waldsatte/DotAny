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
  // bytes go to the app's side a part at a time (3 MB, a whole number of base64 groups, so each part stands alone): a
  // large file is never one huge string in the page and in the bridge at once
  const PART = 3 * 1024 * 1024;
  async function putBytes(path, u8) {
    let at = 0;
    do {
      const end = Math.min(u8.length, at + PART);
      await invoke('write_part', { path, data: toBase64(u8.subarray(at, end)), first: at === 0, last: end === u8.length });
      at = end;
    } while (at < u8.length);
  }
  // a file opened from a chosen folder (or from an app that lets DotAny write) is a copy tied to its document: what is
  // written to the copy goes back to the document too
  async function syncBack(path) {
    if (ios) return !!((await ask('syncBack', { path })) || {}).ok;
    try { return !!(android && android.syncBack && android.syncBack(path)); } catch { return false; }
  }
  // after a write: a copy whose original took the same bytes holds nothing of its own; one whose original did not (or
  // that has none) now holds the only copy of the change, and is kept
  async function written(path) { keep(path, !(await syncBack(path))); touch(path); }
  async function writeText(text, path = file && file.path) { await invoke('write_text', { path, text }); await written(path); }
  async function writeBytes(data, path = file && file.path) {
    const u8 = data instanceof Uint8Array ? data : new Uint8Array(data instanceof Blob ? await data.arrayBuffer() : data);
    await putBytes(path, u8);
    await written(path);
  }
  // a file written only to be looked at for a moment (a file inside an archive): it is no copy of anything, and is
  // swept away after a day
  async function writePassing(data, path) {
    const u8 = data instanceof Uint8Array ? data : new Uint8Array(data instanceof Blob ? await data.arrayBuffer() : data);
    await putBytes(path, u8);
  }
  // a PDF's marks written into it on the app's side (src-tauri/src/pdf.rs, the PDF tool's own writer), then handed back
  // to where the file came from. `plan` is that writer's plan; `session` names this opening of the page, so every save
  // starts again from the file as it was opened. Rejects with "damaged" when the file can't be read as a PDF again
  async function writePdf(plan, session, path = file && file.path) {
    if (!inApp) return;
    await invoke('pdf_save', { path, session, plan: JSON.stringify(plan) });
    await written(path);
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
    await written(path);
    return assigned;
  }

  // a film's keyframes, where a cut can land without encoding it again, and whether it can be cut at all (film.rs);
  // null outside the app
  async function filmFacts(path = file && file.path) {
    if (!inApp) return null;
    try { return await invoke('film_facts', { path }); } catch { return null; }
  }
  // the part of the film from keyframe fromKey to keyframe toKey (null: the film's own start or end), written to out:
  // the film itself, or a new clip beside it
  async function filmTrim(fromKey, toKey, out, path = file && file.path) {
    await invoke('film_trim', { path, fromKey, toKey, out });
    await written(out);
  }

  // ---- a document as a PDF. Words, tables and slides are laid out by the system's printing (Android's print adapter,
  //      iPhone's print renderer) from an HTML file that holds its pictures as data; pictures go in as JPEGs, one to a
  //      page, through src-tauri/src/pictures.rs. Outside the app there is neither ----
  // `html` on pages of `width` × `height` points (A4 unless given) with `margin` all round, written to `out`. One at a
  // time. Answers the number of pages, 0 when no PDF could be made
  let printing = Promise.resolve();
  function printPdf(html, out, { width = 595.28, height = 841.89, margin = 0 } = {}) {
    const job = printing.then(async () => {
      if (!inApp) return 0;
      const src = dir() + '/.passing/print-' + Date.now() + '.html';
      // Android's web view stops writing when the print settings carry margins, so there they are the page's own
      if (android && margin) {
        const page = `<style>@page { margin: ${margin}pt; }</style>`;
        html = /<head>/i.test(html) ? html.replace(/<head>/i, (h) => h + page) : page + html;
      }
      await writePassing(new TextEncoder().encode(html), src);
      if (ios) return ((await ask('printPdf', { html: src, path: out, width, height, margin })) || {}).pages || 0;
      if (!android || !android.printPdf) return 0;
      return new Promise((res) => { host.__dotanyPrinted = (n) => res(n || 0); android.printPdf(src, out, width, height); });
    });
    printing = job.catch(() => 0);
    return job;
  }
  // pictures, each { jpeg: Blob, width, height } (in pixels), as a PDF of one page each, the page the picture's size.
  // Answers the number of pages
  async function picturesPdf(pictures, out) {
    if (!inApp) return 0;
    const at = Date.now(), list = [];
    for (let i = 0; i < pictures.length; i++) {
      const path = `${dir()}/.passing/picture-${at}-${i}.jpg`;
      await writePassing(pictures[i].jpeg, path);
      list.push({ path, width: pictures[i].width, height: pictures[i].height });
    }
    return invoke('pictures_pdf', { pictures: list, out });
  }
  // a copy of part of the page that stands on its own: its pictures, and pictures set as backgrounds, turned into data,
  // so the HTML can be laid out where the app's files can't be fetched
  async function standalone(node) {
    const copy = node.cloneNode(true);
    const from = [node, ...node.querySelectorAll('*')], to = [copy, ...copy.querySelectorAll('*')];
    const seen = new Map();
    const asData = (src) => {
      if (!seen.has(src)) {
        seen.set(src, fetch(src).then((r) => r.blob()).then((b) => new Promise((res) => {
          const fr = new FileReader();
          fr.onload = () => res(fr.result); fr.onerror = () => res('');
          fr.readAsDataURL(b);
        })).catch(() => ''));
      }
      return seen.get(src);
    };
    const jobs = [];
    from.forEach((e, i) => {
      const c = to[i];
      if (e instanceof HTMLImageElement) {
        const src = e.currentSrc || e.src;
        if (src && !src.startsWith('data:')) jobs.push(asData(src).then((d) => { c.removeAttribute('srcset'); c.setAttribute('src', d); }));
      } else if (e instanceof SVGImageElement) {
        const at = e.hasAttribute('href') ? 'href' : 'xlink:href', src = e.getAttribute(at);
        if (src && !src.startsWith('data:')) jobs.push(asData(new URL(src, location.href).href).then((d) => c.setAttribute(at, d)));
      }
      const bg = e.style && e.style.backgroundImage;
      if (bg && bg.includes('url(')) {
        const urls = [...bg.matchAll(/url\(["']?([^"')]+)["']?\)/g)].map((m) => m[1]).filter((u) => !u.startsWith('data:'));
        if (urls.length) jobs.push(Promise.all(urls.map((u) => asData(new URL(u, location.href).href))).then((ds) => {
          let s = bg;
          urls.forEach((u, k) => { s = s.split(u).join(ds[k]); });
          c.style.backgroundImage = s;
        }));
      }
    });
    await Promise.all(jobs);
    return copy;
  }

  // ---- converting a file without showing it. The list opens the file's page out of sight, with &convert=1 (converter,
  //      below); the page reads its file as always and then says what it can write (convertible), and touches neither
  //      the system bars nor the recent list. What it writes is a passing file ----
  const converting = layer && q.get('convert') === '1';
  // the page's word once its file is read: { make(key, out, progress) → { details } }, or null when it can't be read
  function convertible(c) {
    if (!converting) return;
    try { host.__dotanyShell.convertible(window, c); } catch { /* the job is gone */ }
  }
  // files shared to "Convert with DotAny" (Android's second share entry); the iPhone has no such entry yet
  async function takeConvert() {
    try { return JSON.parse((android && android.takeConvert && android.takeConvert()) || '[]'); } catch { return []; }
  }
  // back to the app the file was shared from
  const quit = () => { try { if (android) android.quit(); } catch { /* stays */ } };

  // ---- archives a page can't read by itself (7z, bzip2, xz, a ZIP with locked entries): listed and taken out on the
  // app's side (src-tauri/src/archive.rs), whose reader is the desktop Archive's. Outside the app there is none ----
  // what is inside: { kind, entries: [{ i, n | r, d, s, c, t | u, l }] }. Rejects with "locked" (the names need the
  // password), "wrong" or "damaged"
  async function archiveList(path, password = null) {
    if (!inApp) throw new Error('damaged');
    return invoke('archive_list', { path, password });
  }
  // takes entries out, each to its own file: `out` is [{ i, to }], and `onStep({ i, ok, why })` hears of each one as it
  // is done (why: "password", "unsupported" or "damaged"). `job` is the caller's number for archiveStop. A file taken
  // out to keep counts as written, as writeBytes's do; one written only to be looked at (`passing`) does not. Answers
  // false when stopped
  async function archiveExtract(path, password, out, job, onStep, passing = false) {
    if (!inApp) throw new Error('damaged');
    const to = new Map(out.map((o) => [o.i, o.to])), done = [];
    let heard = 0, all = null;
    const ch = new tauri.core.Channel();
    ch.onmessage = (st) => {
      heard++;
      if (st.ok && !passing) done.push(written(to.get(st.i)));
      if (onStep) onStep(st);
      if (all && heard >= all.sent) all.go();
    };
    const r = await invoke('archive_extract', { path, password, out, job, on: ch });
    // the last steps can arrive after the answer: wait for as many as were sent (or a moment, if one is lost)
    if (heard < r.sent) await new Promise((go) => { all = { sent: r.sent, go }; setTimeout(go, 2000); });
    await Promise.all(done);
    return r.finished;
  }
  const archiveStop = (job) => (inApp ? invoke('archive_stop', { job }) : Promise.resolve());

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
    const was = recent().find((e) => e.path === entry.path);
    const list = recent().filter((e) => e.path !== entry.path);
    // opened again from the list, the file comes without its size: the one it was listed with is kept
    const size = entry.size || (was && was.size) || 0;
    list.unshift({ ...entry, size, kind: kindOf(entry.name), ext: extOf(entry.name), time: Date.now() });
    saveRecent(list);
  }
  function forget(path) { saveRecent(recent().filter((e) => e.path !== path)); }
  // a new file a page wrote beside the open one (save as): it is listed in Recent, under the folder the open file is
  // listed with, so it can be found and opened again, or taken off with the list's own remove
  async function made(path) {
    const was = file && recent().find((e) => e.path === file.path);
    let size = 0;
    try { size = (await info(path)).size || 0; } catch { /* listed without a size */ }
    remember({ path, name: path.split(/[\\/]/).pop(), size, folder: (was && was.folder) || (/[\\/]Inbox[\\/]/.test(path) ? '下载' : 'DotAny') });
  }
  function touch(path) {
    const list = recent(), e = list.find((x) => x.path === path);
    if (e) { e.time = Date.now(); saveRecent([e, ...list.filter((x) => x !== e)]); }
  }

  // ---- the copies the app works on. A file that came in from another app, or from a chosen folder, is a copy in the
  //      app's own space (Android: DotAny/Inbox and DotAny/Linked; iPhone: Linked, outside Documents). A copy holds
  //      nothing of its own while it is as it came, or while every change went back to its original: such a copy is
  //      deleted when its row is taken off the list, and when it has not been opened for 30 days. A copy whose change
  //      could not go back is the only place that change is, and stays until it is deleted by hand. On iPhone a file
  //      in Documents is the person's own (Files shows it) and is never deleted by the app ----
  const KEPT = 'dotany.kept', MONTH = 30 * 86400000, DAY = 86400000;
  const kept = () => { try { return new Set(JSON.parse(localStorage.getItem(KEPT) || '[]')); } catch { return new Set(); } };
  const setKept = (set) => { try { localStorage.setItem(KEPT, JSON.stringify([...set])); } catch { /* full */ } };
  function keep(path, on) {
    const set = kept();
    if (on === set.has(path)) return;
    if (on) set.add(path); else set.delete(path);
    setKept(set);
  }
  // the folders that hold copies, and whether a path is one
  const copyDirs = () => {
    const d = dir();
    if (!d) return [];
    if (ios) return [d.replace(/\/Documents\/?$/, '') + '/Library/Application Support/DotAny/Linked'];
    return [d + '/Inbox', d + '/Linked'];
  };
  const isCopy = (path) => !!path && copyDirs().some((c) => path.startsWith(c + '/'));
  // a row taken off the list: a copy that holds nothing of its own goes with it
  async function dismiss(path) {
    forget(path);
    if (inApp && isCopy(path) && !kept().has(path)) { try { await invoke('delete_file', { path }); } catch { /* already gone */ } }
  }
  // once per start of the list: copies not opened for 30 days, and those no row points at any more; what was
  // written only to be shared, after a day
  async function sweep() {
    if (!inApp || !dir()) return;
    const now = Date.now(), held = kept();
    for (const e of recent()) {
      if (isCopy(e.path) && !held.has(e.path) && now - (e.time || 0) > MONTH) {
        try { await invoke('delete_file', { path: e.path }); } catch { /* already gone */ }
        forget(e.path);
      }
    }
    const keepPaths = [...recent().map((e) => e.path).filter(Boolean), ...held];
    try { await invoke('sweep', { dirs: copyDirs(), keep: keepPaths, olderMs: MONTH }); } catch { /* next time */ }
    try { await invoke('sweep', { dirs: [dir() + '/.share', dir() + '/.passing', dir() + '/.convert'], keep: [...held], olderMs: DAY }); } catch { /* next time */ }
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
.way-conv { position: fixed; z-index: -1; inset: 0; width: 100%; height: 100%; border: 0; opacity: 0; pointer-events: none; }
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
  // a player put away while it plays on (see park): its layer stays, out of sight to the right, until it is opened
  // again from the mini player, or a sound or a film is opened in its place
  let parked = null;
  function slide(el, from, to, done) {
    el.style.transform = to === 'none' ? '' : to;
    if (still) { if (done) done(); return; }
    el.animate([{ transform: from }, { transform: to }], { duration: T3, easing: ease }).finished.then(done || null, done || null);
  }
  function openLayer(url) {
    if (busy) return;
    if (lay) { lay.frame.src = url; return; }
    if (parked) {
      // the song playing on, opened again from the list, is the player as it was left; another sound or a film ends it
      const want = new URL(url, location.href).searchParams.get('p'), kind = kindOf(new URL(url, location.href).searchParams.get('n') || '');
      if (want && want === playingPath()) { unpark(); return; }
      if (kind === 'audio' || kind === 'video') dropParked();
    }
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
      // the list takes its new order (this file at the top) while the file covers it, so it does not move on the way back
      slide(box, 'translateX(100%)', 'none', () => { busy = false; if (lay === me) listAgain(); });
    };
    setTimeout(me.start, SETTLE);
  }
  function listAgain() {
    const ph = document.querySelector('.phone');
    if (ph && ph.refresh) ph.refresh();
  }
  // `keep`: the page plays on (a player put away while it plays): its layer slides away as always but stays, hidden
  function closeLayer(keep) {
    if (!lay) return;
    const me = lay;
    lay = null;
    busy = true;
    document.body.inert = false;
    if (keep) { dropParked(); parked = me; }
    // still covered here: what changed while the file was open is on the list before it comes into sight
    listAgain();
    slide(document.body, 'translateX(-24%)', 'none');
    slide(me.box, 'none', 'translateX(100%)', () => {
      if (parked === me) me.box.style.visibility = 'hidden'; else { ended(me); me.box.remove(); }
      busy = false;
      listAgain();
    });
    bars();
    told();
  }
  // the parked player, back as it was: the layer slides in over the list again
  function unpark() {
    const me = parked;
    if (!me || busy) return;
    parked = null; lay = me; busy = true;
    me.box.style.visibility = '';
    document.body.inert = true;
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    try { me.frame.contentWindow.__dotanyPlayer.shown(); } catch { /* gone */ }
    // the system bars take the player's colour again, as when it was opened
    try { me.frame.contentWindow.DotAny.bars(); } catch { /* gone */ }
    slide(document.body, 'none', 'translateX(-24%)');
    slide(me.box, 'translateX(100%)', 'none', () => { busy = false; });
    told();
  }
  function dropParked() {
    if (!parked) return;
    const me = parked;
    parked = null;
    ended(me);
    me.box.remove();
    told();
  }

  // ---- what is playing. A player page says what it plays (media); the list keeps the last word, shows it in the mini
  //      player while the page is parked, and hands it to Android, whose web view does not pass the page's own
  //      navigator.mediaSession on to the system (iPhone's does, so there the page's own word is enough). The system's
  //      buttons come back through __dotanyMedia and go to the page that is playing ----
  let player = null; // { win, info }
  const watchers = new Set();
  function told() { for (const f of watchers) { try { f(); } catch { /* a watcher's own trouble */ } } }
  function ended(me) {
    let w = null;
    try { w = me.frame.contentWindow; } catch { /* gone */ }
    if (player && (!w || player.win === w)) { player = null; tellPhone(null); }
  }
  function playingPath() { return player && player.info && player.info.path; }
  function tellPhone(info) {
    if (!android || !android.media) return;
    try { android.media(info ? JSON.stringify(info) : ''); } catch { /* the system's card is a bonus */ }
  }
  // the colour of what fills a page: the first thing behind the middle of the screen that is not see-through
  function groundOf(win) {
    // what touches the top of the page: the status bar above it continues it. Taken from the middle of the screen it
    // would be the content (a white PDF page) rather than the top bar sitting right under the status bar.
    const d = win.document, top = d.elementFromPoint(win.innerWidth / 2, 1);
    // only something as wide as the screen counts: the file name in the middle of the top bar is not its ground
    for (let e = top; e; e = e.parentElement) {
      const r = e.getBoundingClientRect();
      if (r.width < win.innerWidth * .9) continue;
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
      // a player page parks itself only from the layer on screen
      park(win) { if (!lay || lay.frame.contentWindow !== win) return false; closeLayer(true); return true; },
      media(win, info) {
        if (!info) { if (player && player.win === win) { player = null; tellPhone(null); told(); } return; }
        player = { win, info };
        const { cover, ...phone } = info;
        tellPhone(phone);
        told();
      },
      command(cmd, arg) { try { if (player) player.win.__dotanyPlayer[cmd](arg); } catch { /* the page is gone */ } },
      convertible(win, c) { for (const [f, tell] of converters) if (f.contentWindow === win) { tell(c); return; } },
    };
    // the system's play, pause, next, previous and seek (Android's media card, its lock screen, a headset's button)
    window.__dotanyMedia = (cmd, arg) => window.__dotanyShell.command(cmd, arg);
  }
  // a file's page opened out of sight to convert the file: { ready: a promise of the page's converter (null when it
  // can't read the file, or hasn't in a minute and a half), stop() }. Stopping removes the page and what it was doing
  const converters = new Map();
  function converter(path, name) {
    const frame = document.createElement('iframe');
    frame.className = 'way-conv';
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    let tell;
    const ready = new Promise((res) => { tell = res; });
    const late = setTimeout(() => tell(null), 90000);
    converters.set(frame, (c) => { clearTimeout(late); tell(c); });
    frame.src = `${root}view/${kindOf(name)}.html?p=${encodeURIComponent(path)}&n=${encodeURIComponent(name)}&convert=1`;
    html.appendChild(frame);
    return { ready, stop() { clearTimeout(late); tell(null); converters.delete(frame); frame.remove(); } };
  }
  // the mini player's view of it: what plays while its page is parked (null when nothing is), and its buttons
  const nowPlaying = isList ? {
    get info() { return parked && player && parked.frame.contentWindow === player.win ? player.info : null; },
    watch(f) { watchers.add(f); },
    open: () => unpark(),
    command: (cmd, arg) => window.__dotanyShell.command(cmd, arg),
  } : null;
  // a player page: what it plays now (null when it has stopped for good), and putting itself away while it plays on.
  // park is false where the page cannot be parked (it was opened from another file's page, which back returns to)
  function media(info) {
    try { if (host.__dotanyShell) host.__dotanyShell.media(window, info); else { const { cover, ...phone } = info || {}; tellPhone(info ? phone : null); } } catch { /* gone */ }
  }
  function park() { if (!layer || up) return false; try { return host.__dotanyShell.park(window); } catch { return false; } }
  addEventListener('pagehide', () => { if (window.__dotanyPlayer) media(null); });

  // a file opened from the list slides in over it (without the slide when motion is reduced), so the list keeps its
  // scroll, search and kind underneath; one opened from a file's page takes that page's place
  function go(url) {
    if (isList) openLayer(url);
    else location.href = url;
  }

  // opens a file in the page of its kind. One opened from another file's page (a file inside an archive) is a step
  // further from the list: back returns to that page. `passing` opens it without putting it on the recent list
  function open(path, name, extra = {}) {
    name = name || path.split(/[\\/]/).pop();
    if (!extra.passing) remember({ path, name, folder: extra.folder || (/[\\/]Inbox[\\/]/.test(path) ? '下载' : 'DotAny'), size: extra.size || 0, uri: extra.uri });
    go(`${root}view/${kindOf(name)}.html?p=${encodeURIComponent(path)}&n=${encodeURIComponent(name)}${file ? '&up=1' : ''}`);
  }
  // back to where the page was opened from: the file's page it was opened from, else the list (the layer slides away;
  // a file's page opened on its own goes to the list)
  const up = q.get('up') === '1';
  const back = () => {
    if (up && history.length > 1) { history.back(); return; }
    if (layer) host.__dotanyShell.close(); else location.href = root + 'index.html';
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
    if (kept().has(path)) { keep(path, false); keep(to, true); }
    if (file && file.path === path) {
      file.path = to; file.name = newName;
      history.replaceState(null, '', `?p=${encodeURIComponent(to)}&n=${encodeURIComponent(newName)}${up ? '&up=1' : ''}`);
    }
    return to;
  }
  // whether a file is there, without reading it
  const exists = async (path) => { if (!inApp) { try { return (await fetch(url(path), { method: 'HEAD' })).ok; } catch { return false; } } try { await invoke('file_info', { path }); return true; } catch { return false; } };

  // the system's ways out. Each resolves when the system is done, true if something was written
  const nameOf = (path) => path.split(/[\\/]/).pop();
  const share = (path = file && file.path) => { if (ios) ask('share', { path }); else if (android) android.share(path); };
  // shares what is on the screen when it has not been written to the file yet: the bytes go into a copy with the file's
  // own name in the app's hidden .share folder, and the open file is left as it is
  async function shareCopy(data, name = file && file.name) {
    const path = dir() + '/.share/' + name;
    const u8 = data instanceof Uint8Array ? data : new Uint8Array(data instanceof Blob ? await data.arrayBuffer() : data);
    await putBytes(path, u8);
    share(path);
  }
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
  // the phone's own volume, from 0 to 1, which a slide on a film turns as the players do. Android sets its media volume;
  // iPhone's bridge sets it through the system's volume control (volume, setVolume), left off here until that has been
  // tried on a device. Where it can't be set, volumeAt is null
  const IOS_VOLUME = false;
  let iosVolume = 1;
  const volumeAt = () => {
    if (android && android.mediaVolume) { try { return android.mediaVolume(); } catch { return null; } }
    if (ios && IOS_VOLUME) { ask('volume').then((r) => { if (r) iosVolume = r.v; }); return iosVolume; }
    return null;
  };
  const setVolume = (v) => {
    if (android && android.setMediaVolume) { try { android.setMediaVolume(v); } catch { /* left as it was */ } }
    else if (ios && IOS_VOLUME) { iosVolume = v; ask('setVolume', { v }); }
  };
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
        setKept(new Set([...kept()].map((p) => (p.startsWith(from) ? to + p.slice(from.length) : p))));
      }
      try { localStorage.setItem(DIR, now); } catch { /* full */ }
    });
  }
  // where files that came in (and files taken out of an archive) go: Android keeps them in DotAny's Inbox; on iPhone
  // Documents/Inbox belongs to the system (an app may not write there), so they go into Documents itself
  const inbox = () => (ios ? dir() : dir() + '/Inbox');
  const newDocument = async () => invoke('new_document', { dir: dir() });
  const remove = async (path) => { await invoke('delete_file', { path }); forget(path); keep(path, false); };
  // a file the app writes beside the open one (save as, a picture of a page, a file taken out of an archive)
  const sibling = (name) => (file ? file.path.replace(/[^\\/]+$/, '') : dir() + '/') + name;
  async function info(path = file && file.path) { return (await invoke('file_info', { path })) || { size: 0, modified: 0 }; }

  // the system bars take the page's ground colour
  function bars() {
    if ((!android && !ios) || converting) return;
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
    inApp, ios, file, KINDS, extOf, kindOf, url, readBytes, readText, decode, writeText, writeBytes, writePassing,writePdf, readWord, writeWord, archiveList, archiveExtract, archiveStop, filmFacts, filmTrim, version, rename, remove, exists,
    folders, pickFolder, removeFolder, listFolders, copyOf, openUri, takeIncoming,
    recent, remember, forget, made, dismiss, sweep, open, back, share, shareCopy, saveTo, saveToPhotos, pickFile, haptic, volumeAt, setVolume, soundOn, dir, inbox, newDocument, sibling, info,
    bars, setBack: (fn) => { onBack = fn; }, layer, media, park, nowPlaying,
    written, printPdf, picturesPdf, standalone, converting, convertible, converter, takeConvert, quit,
  };
})();
