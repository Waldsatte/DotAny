// The tabs' line of a window that is one of DotAny's tabs. Every file is a program of its own with a window of its own;
// the windows of one group stand at one place and one of them shows. So each page draws the same line of tabs from the
// same list, which DotAny (the hub) keeps and sends to all of them (shared/rust/src/tabs.rs), and going to another tab
// shows another window with the line exactly where it was.
//
// Run before the page's own scripts. Plain JavaScript, not a module: it is put into the page as it is.
// Two files can stand side by side in it: then the one at the left draws the row, the one at the right its own tab, and
// what they do together goes from page to page through DotAny ('peer').
//
// `window.__DOTANY_TABS__` is { id, name, off, css }: this window's tab (0 for DotAny's own page), what it is called with no
// file in it, whether tabs are turned off (then DotAny's own page is as it is without them), and tabs.css.
// The page's drop sheet (shell/drop.js) asks its `carried` about files held over the window, and gives it `give`, which
// puts files into the file that is open here.
(() => {
  if (window.top !== window || !window.__DOTANY_TABS__) return;
  // the page begins again for a file opened anew (shell/begin.js): with that file, and the settings as they are now
  const again = sessionStorage.getItem('dotany-again');
  if (again) Object.assign(window.__DOTANY__, JSON.parse(again));
  // this runs before there is anything in the document, its root included
  if (document.documentElement) line();
  else
    new MutationObserver((_, eye) => {
      if (!document.documentElement) return;
      eye.disconnect();
      line();
    }).observe(document, { childList: true });

  function line() {
    const me = window.__DOTANY_TABS__.id;
    const I = window.__TAURI_INTERNALS__;
    const root = document.documentElement;
    const label = I.metadata.currentWindow.label;
    const on = (event, fn) =>
      I.invoke('plugin:event|listen', {
        event,
        target: { kind: 'WebviewWindow', label },
        handler: I.transformCallback((e) => fn(e.payload)),
      });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(window.__DOTANY_TABS__.css);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    const say = (msg) => I.invoke('tabs_say', { msg });

    const LINES = {
      plus: "<path d='M5 12h14'/><path d='M12 5v14'/>",
      close: "<path d='M18 6 6 18'/><path d='m6 6 12 12'/>",
      chevron: "<path d='m6 9 6 6 6-6'/>",
      open: "<path d='m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2'/>",
      link: "<path d='M9 17H7A5 5 0 0 1 7 7h2'/><path d='M15 7h2a5 5 0 1 1 0 10h-2'/><line x1='8' x2='16' y1='12' y2='12'/>",
      next: "<path d='M12 5v14'/><path d='m19 12-7 7-7-7'/>",
      beside: "<rect width='18' height='18' x='3' y='3' rx='2'/><path d='M12 3v18'/>",
      putin:
        "<path d='M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z'/><path d='M14 2v5a1 1 0 0 0 1 1h5'/><path d='M9 15h6'/><path d='M12 18v-6'/>",
      subs: "<rect width='18' height='14' x='3' y='5' rx='2' ry='2'/><path d='M7 15h4M15 15h2M7 11h2M13 11h4'/>",
      picture:
        "<path d='M16 5h6'/><path d='M19 2v6'/><path d='M21 11.5V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7.5'/><path d='m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21'/><circle cx='9' cy='9' r='2'/>",
      academic:
        "<g><path d='M8 3H7a2 2 0 0 0-2 2v5a2 2 0 0 1-2 2 2 2 0 0 1 2 2v5c0 1.1.9 2 2 2h1'/><path d='M16 21h1a2 2 0 0 0 2-2v-5c0-1.1.9-2 2-2a2 2 0 0 1-2-2V5a2 2 0 0 0-2-2h-1'/></g><circle cx='12' cy='12' r='2.88' class='dot'/>",
      archive:
        "<g><rect width='20' height='5' x='2' y='3' rx='1'/><path d='M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8'/></g><g stroke-width='2.36' class='ink'><path d='M10 12h4'/></g>",
      audio:
        "<g><circle cx='12' cy='12' r='10'/><path d='M6 12c0-1.7.7-3.2 1.8-4.2'/><path d='M18 12c0 1.7-.7 3.2-1.8 4.2'/></g><circle cx='12' cy='12' r='2.88' class='dot'/>",
      books:
        "<g><path d='m20 13.7-2.1-2.1a2 2 0 0 0-2.8 0L9.7 17'/><path d='M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20'/></g><circle cx='10' cy='8' r='2.88' class='dot'/>",
      hub: "<g><rect width='7' height='7' x='3' y='3' rx='1'/><rect width='7' height='7' x='14' y='3' rx='1'/><rect width='7' height='7' x='3' y='14' rx='1'/></g><circle cx='17.5' cy='17.5' r='3.08' class='dot'/>",
      image:
        "<g><rect width='18' height='18' x='3' y='3' rx='2' ry='2'/><path d='m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21'/></g><circle cx='9' cy='9' r='2.38' class='dot'/>",
      model:
        "<g><path d='M20.341 6.484A10 10 0 0 1 10.266 21.85'/><path d='M3.659 17.516A10 10 0 0 1 13.74 2.152'/><circle cx='19' cy='5' r='2'/><circle cx='5' cy='19' r='2'/></g><circle cx='12' cy='12' r='3.88' class='dot'/>",
      molecule:
        "<g><path d='M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z'/></g><circle cx='12' cy='12' r='2.88' class='dot'/>",
      pdf: "<g><path d='m18 13-.654-4.736a4 4 0 00-2.756-3.266l-9.163-2.9a2 2 0 00-2.017.493l-.82.819a2 2 0 00-.492 2.017l2.9 9.163a4 4 0 003.266 2.756L13 18'/><path d='M18.648 12.352a1.205 1.205 0 011.704 0l1.296 1.296a1.205 1.205 0 010 1.704l-6.296 6.296a1.205 1.205 0 01-1.704 0l-1.296-1.296a1.205 1.205 0 010-1.704z'/><path d='m3 3 6.586 6.586'/></g><circle cx='11' cy='11' r='2.88' class='dot'/>",
      recorder: "<g><circle cx='12' cy='12' r='10'/></g><circle cx='12' cy='12' r='4.88' class='dot'/>",
      sheets:
        "<g><path d='M3 9h18'/><path d='M9 3v18'/><rect x='3' y='3' width='18' height='18' rx='2'/></g><circle cx='15' cy='15' r='2.38' class='dot'/>",
      slides:
        "<g><path d='M2 3h20'/><path d='M21 3v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V3'/><path d='m7 21 5-5 5 5'/></g><circle cx='12' cy='9.3' r='2.18' class='dot'/>",
      text: "<g><path d='M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z'/><path d='M14 2v5a1 1 0 0 0 1 1h5'/><path d='M10 9H8'/><path d='M16 13H8'/><path d='M12.6 17H8'/></g><circle cx='16.1' cy='17' r='1.43' class='dot'/>",
      video:
        "<g><circle cx='12' cy='10' r='8'/><path d='M7 22h10'/><path d='M12 22v-4'/></g><circle cx='12' cy='10' r='3.88' class='dot'/>",
    };
    const icon = (n) => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${LINES[n] || LINES.text}</svg>`;
    const el = (tag, cls, text) => {
      const e = document.createElement(tag);
      if (cls) e.className = cls;
      if (text != null) e.textContent = text;
      return e;
    };
    const EN = {
      新建或打开: 'New or open',
      关闭标签页: 'Close tab',
      已打开: 'Open tabs',
      新建: 'New',
      '文档::新建': 'Document',
      '表格::新建': 'Spreadsheet',
      '压缩包::新建': 'Archive',
      '录音::新建': 'Recording',
      打开本地文件: 'Open a local file',
      '移回 DotAny': 'Move back to DotAny',
      移到新窗口: 'Move to a new window',
      关闭: 'Close',
      关闭其他标签页: 'Close other tabs',
    };
    // the page's own tables, once it has them (i18n.js)
    const T = (z, vars) =>
      window.__DOTANY_T__
        ? window.__DOTANY_T__(z, vars)
        : /^zh/i.test(root.lang || navigator.language)
          ? z.split('::')[0]
          : EN[z] || z;
    const T1 = 140,
      T2 = 240,
      T3 = 420;
    // The Mac draws the window's buttons itself, at the left: the row starts after them, and nothing of the window's is at
    // its right. A page that is the right half has none
    const mac = /mac/i.test(navigator.platform),
      stripX = () => (mac && halfOf() !== 'r' ? 86 : 12),
      inset = () => (mac && halfOf() !== 'r' ? 76 : 0),
      // DotAny and the system count the Mac's screen as the page does, whatever its scale
      scale = () => (mac ? 1 : devicePixelRatio);
    const HOME_W = 38,
      PLUS = 34,
      GAP = 2,
      LEAST = 92,
      MOST = 208;
    // the least a window is for two files side by side (tabs/half.rs), and the line at its top
    const WIDE = 600,
      STRIP = 52;

    // what DotAny sent last: { tabs: [{ id, tool, name, edited, fresh, tight, path, from }], active, seen, apart, and
    // half: '' | 'l' | 'r', right: the right half is the one in use, same: both halves are of one tool, shut: the cards
    // of what was just closed, via: the tab a held file came in through }
    const off = !!window.__DOTANY_TABS__.off;
    let state = { tabs: [], active: me, seen: [], apart: me !== 0 || off };
    let tabs = [],
      home = null,
      scroll = 0,
      from = 0,
      all = 0,
      view = 0,
      laid = false,
      had = 0,
      calmed = 0,
      full = false;
    let held = null,
      grab = 0,
      dragging = false;
    let bar,
      strip,
      pill,
      add,
      veil,
      fileMenu = null,
      meta = 0,
      metaTight = 0;
    root.classList.toggle('in-tabs', me === 0 && !off);
    root.classList.toggle('is-hub', me === 0);
    const halfOf = () => (state.apart || full ? '' : state.half || '');
    const mineOf = () => tabs.find((t) => t.id === me);
    const calm = matchMedia('(prefers-reduced-motion: reduce)');

    // ---------- the row ----------
    const ruler = document.createElement('canvas').getContext('2d');
    const natural = (t) => {
      ruler.font = '13px "Stack Sans Text", "HarmonyOS Sans SC", "Microsoft YaHei UI", sans-serif';
      return Math.ceil(ruler.measureText(t.name).width) + 90;
    };
    function makeTab(id) {
      const t = { id, el: el('div', 'tab' + (id === 0 ? ' home' : '')), w: 0, x: 0, born: true, name: '' };
      t.el.setAttribute('role', 'tab');
      if (id === 0) {
        t.el.innerHTML = icon('hub');
        t.nm = el('span', 'nm', 'DotAny');
        t.el.title = 'DotAny';
        t.el.append(t.nm);
      } else {
        t.nm = el('span', 'nm');
        t.menu = el('span', 'menu');
        t.menu.innerHTML = icon('chevron');
        const end = el('button', 'end');
        end.type = 'button';
        end.innerHTML = icon('close');
        t.end = end;
        end.setAttribute('aria-label', T('关闭标签页'));
        end.addEventListener('pointerdown', (e) => e.stopPropagation());
        end.addEventListener('mousedown', (e) => e.preventDefault());
        // the tab under it would take the click as its own and open the file's menu
        end.addEventListener('click', (e) => {
          e.stopPropagation();
          say({ close: id });
        });
        t.el.append(t.nm, t.menu, end);
      }
      // a press goes to the tab at once; what follows (another place in the row, a window of its own) is followed by
      // DotAny from where the pointer is on the screen, whichever window is showing by then
      t.el.addEventListener('pointerdown', (e) => {
        if (e.button === 1) {
          e.preventDefault();
          if (id !== 0) say({ close: id });
          return;
        }
        if (e.button !== 0) return;
        shut();
        hidePeek();
        if (id === 0) {
          say({ activate: 0, scroll });
          return;
        }
        dragging = false;
        say({ grab: id, at: e.clientX - t.el.getBoundingClientRect().left, scroll });
      });
      t.el.addEventListener('mousedown', (e) => e.preventDefault());
      t.el.addEventListener('click', () => {
        if (id !== 0 && id === me && state.active === me && !dragging && t.was) openFileMenu(t);
      });
      if (id !== 0) {
        t.el.addEventListener('pointerenter', (e) => {
          if (!e.buttons) peekSoon(t);
        });
        t.el.addEventListener('pointerleave', peekLeave);
      }
      // a click opens the menu only of the tab that was already showing when it was pressed
      t.el.addEventListener('pointerdown', () => (t.was = state.active === id && !opened), true);
      t.el.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        hidePeek();
        if (id === 0) return;
        if (id === me && fileMenu) openFileMenu(t);
        else menu(e.clientX, e.clientY, tabRows(t));
      });
      return t;
    }
    function paint(t, d) {
      if (t.tool !== d.tool) {
        t.tool = d.tool;
        t.el.querySelector(':scope > svg')?.remove();
        t.el.insertAdjacentHTML('afterbegin', icon(d.tool));
      }
      if (t.name !== d.name) {
        t.name = d.name;
        t.nm.textContent = d.name;
        t.el.setAttribute('aria-label', d.name);
      }
      Object.assign(t, { path: d.path, from: d.from, edited: d.edited });
      t.tight = d.tight || 0;
      t.el.classList.toggle('edited', !!d.edited);
      t.el.classList.toggle('fresh', !!d.fresh);
    }
    // The list as DotAny has it: tabs that are new come in, those that went close up where they stood
    function take(next, now) {
      const before = halfOf();
      // on the way out of sight: what was open over the page isn't there when it comes back
      if (state.active === me && next.active !== me && next.half !== 'r' && document.body) {
        shut();
        hush();
      }
      state = next;
      if (!bar) return;
      halves(before);
      const was = tabs.filter((t) => t.id !== 0).length;
      root.classList.toggle('in-tabs', !state.apart && !full);
      const by = new Map(tabs.map((t) => [t.id, t]));
      const list = [
        home,
        ...state.tabs.map((d) => {
          const t = by.get(d.id) || makeTab(d.id);
          paint(t, d);
          return t;
        }),
      ];
      const gone = tabs.filter((t) => !list.includes(t));
      // from one tab to another in a row that stays as it is: shorter than when tabs come and go
      const went = tabs.length > 1 && !gone.length && had === list.length && !list.some((t) => t.born);
      tabs = list;
      if (went && !strip.querySelector('.tab.on')?.isSameNode(tabs.find((t) => t.id === state.active)?.el)) {
        clearTimeout(calmed);
        strip.classList.add('quick');
        calmed = setTimeout(() => strip.classList.remove('quick'), T2 + 60);
      } else if (!went) strip.classList.remove('quick');
      tabs.forEach((t) => {
        if (!t.el.isConnected) strip.append(t.el);
        t.el.classList.toggle('on', t.id === state.active);
        t.el.setAttribute('aria-selected', String(t.id === state.active));
      });
      if (peek && !tabs.some((t) => t.id === peek.id && t.id !== state.active)) hidePeek();
      gone.forEach((t) => {
        t.el.classList.add('out');
        t.el.classList.remove('on', 'held');
        Object.assign(t.el.style, { width: '0px', opacity: 0 });
        setTimeout(() => t.el.remove(), T3);
        if (held && held.id === t.id) held = null;
      });
      layout(now);
      // the last one goes as DotAny's sign takes its room again: it makes way to the right
      if (was && tabs.length === 1) gone.forEach((t) => (t.el.style.transform = `translateX(${from}px)`));
      cards(now);
      tie();
    }
    const wins = () => (mac || halfOf() === 'l' ? 0 : 124);
    function measure() {
      const wide = innerWidth,
        files = tabs.filter((t) => t.id !== 0),
        half = halfOf();
      // the right half has its own tab and nothing else; the left one has no buttons of the window over it
      const sign = half === 'r' ? 0 : files.length ? HOME_W : 10 + home.nm.offsetWidth + 10;
      from = half === 'r' ? 0 : sign + GAP;
      // the tools' own buttons keep the same room for all the tabs: that of the tool with most of them
      const right = Math.max(127, ...files.map((t) => t.tight));
      const most = Math.max(LEAST, wide - stripX() - wins() - right - 20 - from - (half === 'r' ? 0 : PLUS));
      let left = most - files.length * GAP,
        n = files.length;
      view = most;
      const byId = (id) => files.find((t) => t.id === id);
      const last = [...state.seen].reverse().map(byId).find(Boolean) || files[0];
      const thin = files.length > 1 && files.length * (LEAST + GAP) > most;
      files.forEach((t) => (t.thin = thin && t !== last));
      if (thin) {
        // whole icons only: the row never ends in half of one
        const k = Math.max(0, Math.min(n - 1, Math.floor((most - LEAST - GAP) / (HOME_W + GAP))));
        const w = Math.max(LEAST, Math.min(natural(last), MOST, most - GAP - k * (HOME_W + GAP)));
        files.forEach((t) => (t.w = t.thin ? HOME_W : w));
        view = w + GAP + k * (HOME_W + GAP);
      } else {
        [...files]
          .sort((a, b) => natural(a) - natural(b))
          .forEach((t) => {
            t.w = Math.floor(Math.max(LEAST, Math.min(natural(t), MOST, left / n)));
            left -= t.w;
            n--;
          });
      }
      let x = from;
      files.forEach((t) => {
        t.x = x;
        x += t.w + GAP;
      });
      home.x = 0;
      home.w = sign;
      all = x - from;
      view = Math.min(all, view);
    }
    function layout(now, free) {
      if (!bar) return;
      const active = tabs.find((t) => t.id === state.active) || home;
      const lone = tabs.length === 1,
        sign = bar.classList.contains('lone') ? from : null;
      bar.classList.toggle('lone', lone);
      bar.classList.toggle('home', active === home);
      measure();
      if (active !== home && !free && !held)
        scroll = Math.max(active.x + active.w + GAP - from - view, Math.min(scroll, active.x - from));
      scroll = Math.max(0, Math.min(scroll, all - view));
      const seat = (t) => (t === home ? 0 : t.x - scroll),
        first = !laid;
      // a tab that was not here before starts from nothing, in its place
      const born = tabs.filter((t) => t.born);
      born.forEach((t) => {
        t.born = false;
        if (t === home || first || now) return;
        t.el.classList.add('still');
        const at = { transform: `translateX(${sign ?? seat(t)}px)`, width: '0px' };
        Object.assign(t.el.style, at, { opacity: 0 });
        if (sign != null && t === active) {
          pill.classList.add('still');
          Object.assign(pill.style, at);
        }
      });
      if (born.length) {
        void strip.offsetWidth;
        born.forEach((t) => t.el.classList.remove('still'));
        pill.classList.remove('still');
      }
      strip.classList.toggle('still', !!now || first);
      laid = true;
      had = tabs.length;
      strip.classList.toggle('slid', scroll > 0);
      strip.classList.toggle('full', all > view);
      const width = from + view + (halfOf() === 'r' ? 0 : PLUS);
      strip.style.width = width + 'px';
      strip.style.left = stripX() + 'px';
      add.style.transform = `translateX(${from + view}px)`;
      tabs.forEach((t) => {
        const x = held && held.id === t.id ? held.x : seat(t);
        t.el.classList.toggle('held', !!held && held.id === t.id);
        t.el.classList.toggle('thin', !!t.thin);
        t.el.classList.toggle('small', t !== home && t.w < 118);
        t.el.classList.toggle('cut', t !== home && t.w < natural(t));
        Object.assign(t.el.style, { transform: `translateX(${x}px)`, width: t.w + 'px', opacity: 1 });
        if (t === active) {
          const out = t === home && lone;
          pill.classList.toggle('still', !!held && held.id === t.id);
          Object.assign(pill.style, { transform: `translateX(${out ? from : x}px)`, width: (out ? 0 : t.w) + 'px' });
        }
        if (t.id !== me || me === 0) return;
        // this page's own bar: whether its buttons keep their words, and where its name lies
        const quiet = now || first;
        if (quiet) root.classList.add('sizing');
        root.classList.toggle(
          'tight',
          !state.apart && !full && width + (meta || 300) + stripX() + 20 > innerWidth - wins()
        );
        root.style.setProperty('--tab-x', stripX() + x - 20 - inset() + 28 + 'px');
        root.style.setProperty('--tab-w', t.w + 'px');
        if (quiet) {
          void root.offsetWidth;
          root.classList.remove('sizing');
        }
      });
    }

    // Calls back once what the page is now has reached the window. An animation frame is too early: it is before the
    // drawing, and a page that was hidden takes some frames more, with its old picture in the window until then. The
    // browser reports when a new element was there to be seen, so one is put in: a dot in the row's own colour.
    let probe = null;
    function onScreen(done) {
      // WebKit doesn't report that. There a frame begins once the one before it has been handed over, and a page in a
      // window that is out of sight gets none
      if (!window.PerformanceElementTiming) {
        requestAnimationFrame(() => requestAnimationFrame(() => done()));
        return;
      }
      probe?.remove();
      const mine = (probe = el('span', 'probe', '.'));
      mine.setAttribute('elementtiming', 'dotany-tabs');
      const eye = new PerformanceObserver((list) => {
        if (!list.getEntries().some((e) => e.element === mine)) return;
        eye.disconnect();
        done();
      });
      eye.observe({ type: 'element', buffered: false });
      bar.append(mine);
    }

    // ---------- a file that opens ----------
    function cover(on, now) {
      if (!veil || (on && calm.matches)) return;
      veil.classList.toggle('now', !!now);
      root.classList.toggle('veiled-now', !!now);
      veil.classList.toggle('on', on);
      root.classList.toggle('veiled', on);
      if (now) void veil.offsetWidth;
    }
    // The row as this window is about to show it. The one before it may be in the middle of its motion: this one starts
    // from the same row and goes on from the same moment.
    function come(msg) {
      // shown over the window as it is, this one is the one in use from the first
      if (!msg.under) front(true);
      const late = Date.now() - msg.changed;
      if (!msg.before || !(late < T3) || calm.matches) {
        take(msg.state, !msg.join);
        return;
      }
      tabs.filter((t) => t.id !== 0).forEach((t) => t.el.remove());
      tabs = [home];
      take({ ...msg.before, apart: msg.state.apart }, true);
      void strip.offsetWidth;
      take(msg.state);
      void strip.offsetWidth;
      const past = Date.now() - msg.changed;
      strip.getAnimations({ subtree: true }).forEach((a) => (a.currentTime = past));
    }

    // ---------- held by the pointer ----------
    // DotAny follows the pointer and says where it is: x from the window's left edge, in the window's pixels
    function drag(d) {
      if (d.end) {
        if (!held) return;
        held = null;
        layout();
        say({ order: tabs.filter((t) => t.id !== 0).map((t) => t.id) });
        return;
      }
      dragging = true;
      shut();
      const t = tabs.find((x) => x.id === d.id);
      if (!t) return;
      if (!held || held.id !== t.id) {
        measure();
        grab = d.at == null ? Math.min(60, t.w / 2) : d.at;
        held = { id: t.id, x: 0 };
      }
      held.x = Math.max(from, Math.min(d.x / scale() - stripX() - grab, from + view - t.w));
      const mid = () => held.x + scroll;
      let i = tabs.indexOf(t);
      const swap = (j) => {
        tabs.splice(i, 1);
        tabs.splice(j, 0, t);
        i = j;
        measure();
      };
      for (let n = tabs[i + 1]; n && mid() + t.w > n.x + n.w * 0.55; n = tabs[i + 1]) swap(i + 1);
      for (let n = tabs[i - 1]; i > 1 && mid() < n.x + n.w * 0.45; n = tabs[i - 1]) swap(i - 1);
      layout();
    }

    // ---------- menus ----------
    let pop = null,
      opened = false;
    function shut() {
      if (!pop) return;
      const p = pop;
      pop = null;
      p.classList.remove('on');
      setTimeout(() => p.remove(), T2);
    }
    const row = (r, close) => {
      if (r === '-') return el('i', 'pop-sep');
      if (typeof r === 'string') return el('div', 'pop-title', T(r));
      const b = el('button');
      b.type = 'button';
      if (r[2]) b.innerHTML = icon(r[2]);
      if (r[4]) b.addEventListener('pointerenter', () => say({ warm: r[4] }));
      b.append(r[3] ? r[0] : T(r[0]));
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => {
        close();
        r[1]();
      });
      return b;
    };
    function menu(x, y, rows) {
      shut();
      hush();
      const p = (pop = el('div', 'pop tabs-pop'));
      rows.filter(Boolean).forEach((r) => p.append(row(r, shut)));
      document.body.append(p);
      p.style.left = Math.max(8, Math.min(x, innerWidth - p.offsetWidth - 8)) + 'px';
      p.style.top = Math.min(y, innerHeight - p.offsetHeight - 8) + 'px';
      requestAnimationFrame(() => requestAnimationFrame(() => p.classList.add('on')));
    }
    function addMenu(b) {
      if (pop) {
        shut();
        return;
      }
      const r = b.getBoundingClientRect(),
        make = (tool, ext) => () => say({ make: tool, ext });
      // some tabs are out of sight
      const more = all > view ? tabs.filter((t) => t.id !== 0) : [];
      menu(r.left, r.bottom + 6, [
        ...(more.length
          ? ['已打开', ...more.map((t) => [t.name, () => say({ activate: t.id }), t.tool, true]), '-']
          : []),
        '新建',
        ['文档::新建', make('text', 'docx'), 'text', false, 'text'],
        ['表格::新建', make('sheets', 'xlsx'), 'sheets', false, 'sheets'],
        ['压缩包::新建', make('archive', 'zip'), 'archive', false, 'archive'],
        ['录音::新建', make('recorder', 'wav'), 'recorder'],
        '-',
        ['打开本地文件', () => say({ pick: true }), 'open'],
      ]);
    }
    // what one does with a tab, whatever is in it
    const tabRows = (t) =>
      [
        halfOf() === 'r'
          ? ['退出并排', () => say({ unpair: true })]
          : (halfOf() || innerWidth >= WIDE) && ['并排查看', () => say({ pair: t.id })],
        ['移到新窗口', () => say({ apart: t.id })],
        '-',
        ['关闭', () => say({ close: t.id })],
        (tabs.length > 2 || halfOf()) && ['关闭其他标签页', () => say({ others: t.id })],
      ].filter(Boolean);

    // the page's own menus shut on a press anywhere else
    const hush = () =>
      ['pointerdown', 'mousedown'].forEach(
        (type) =>
          document.body
          && document.body.dispatchEvent(
            new (type === 'mousedown' ? MouseEvent : PointerEvent)(type, { bubbles: true, button: 2 })
          )
      );

    // The file's menu is the tool's own, hung under the tab's left edge. It keeps what is done with this file and goes on
    // with the tab's rows: a new file, another one and the recent ones are under "+" and in DotAny, for every tool, and
    // shutting the file is shutting its tab.
    function openFileMenu(t) {
      if (!fileMenu) {
        const r = t.el.getBoundingClientRect();
        menu(r.left, r.bottom + 6, tabRows(t));
        return;
      }
      const before = [...document.querySelectorAll('.pop.on')];
      fileMenu.click();
      const p = document.querySelector('body > .pop:not(.tabs-pop)');
      if (!p || before.includes(p) || !p.childElementCount) return;
      prune(p);
      [...(p.childElementCount ? ['-'] : []), ...tabRows(t)].forEach((r) => p.append(row(r, hush)));
      const at = t.el.getBoundingClientRect();
      p.style.transformOrigin = '0 0';
      p.style.minWidth = Math.round(at.width) - (p.offsetWidth - parseFloat(getComputedStyle(p).width)) + 'px';
      p.style.left = Math.max(8, Math.min(at.left, innerWidth - p.offsetWidth - 8)) + 'px';
      p.style.top = at.bottom + 6 + 'px';
      // the arrow stands on its head as long as the menu is there
      t.el.classList.add('opened');
      opened = true;
      let seen = false;
      const eye = new MutationObserver(() => {
        if (p.classList.contains('on')) {
          seen = true;
          return;
        }
        if (!seen) return;
        eye.disconnect();
        t.el.classList.remove('opened');
        setTimeout(() => (opened = false), 60);
        setTimeout(() => {
          if (!p.classList.contains('on')) p.style.minWidth = p.style.transformOrigin = '';
        }, T2);
      });
      eye.observe(p, { attributes: true, attributeFilter: ['class'] });
    }
    // a window of its own has the tool's whole menu, and the way back
    function wayBack() {
      const p = document.querySelector('body > .pop:not(.tabs-pop)');
      if (!state.apart || state.alone || !p || !p.childElementCount || p.querySelector('.way-back')) return;
      const title = p.querySelector('.pop-title'),
        rows = [...p.children];
      const own = title ? rows.slice(0, rows.indexOf(title)) : rows;
      const b = row(['移回 DotAny', () => say({ join: me })], hush);
      b.classList.add('way-back');
      // a group of its own, before Close File
      const last = own.findLast((x) => x.matches('button')),
        before = last?.previousElementSibling;
      if (before?.matches('.pop-sep')) before.before(el('i', 'pop-sep'), b);
      else p.append(el('i', 'pop-sep'), b);
    }
    // New, Open…, Close File and the recent files go
    function prune(p) {
      const title = p.querySelector('.pop-title');
      while (title && title.nextSibling) title.nextSibling.remove();
      if (title) title.remove();
      p.querySelector('#menuNew')?.remove();
      [...p.querySelectorAll('button')]
        .filter((b) => /[+⌘]\s?O$/.test(b.querySelector('.hint')?.textContent || ''))
        .forEach((b) => b.remove());
      // Close File is the last row, alone after a line
      const rows = [...p.children];
      while (rows.length && rows.at(-1).matches('.pop-sep')) rows.pop().remove();
      if (rows.length > 1 && rows.at(-2).matches('.pop-sep') && rows.at(-1).matches('button:not([id])'))
        rows.pop().remove();
      [...p.children].forEach((x) => {
        if (
          x.matches('.pop-sep')
          && (!x.previousElementSibling || !x.nextElementSibling || x.nextElementSibling.matches('.pop-sep'))
        )
          x.remove();
      });
    }

    // ---------- this page's own file ----------
    // what its top bar says is what its tab says
    function meet() {
      const head = document.querySelector('.head'),
        where = head?.querySelector('.where'),
        metaEl = head?.querySelector('.meta');
      if (!metaEl) {
        setTimeout(meet, 30);
        return;
      }
      const dot = where.querySelector('.dot'),
        name = where.querySelector('.name'),
        own = window.__DOTANY_TABS__.name.replace(/^DotAny /, '');
      fileMenu = where.querySelector('.file');
      fileMenu?.addEventListener('click', wayBack);
      let told = '';
      const read = () => {
        const empty = root.classList.contains('is-empty');
        const now = {
          edited: !empty && /\b(edited|now)\b/.test(dot.className),
          fresh: !empty && dot.classList.contains('now'),
          name: empty ? own : name.textContent.trim(),
          meta,
          tight: metaTight,
        };
        const text = JSON.stringify(now);
        if (text === told) return;
        told = text;
        say({ file: now });
      };
      new MutationObserver(read).observe(where, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['class'],
      });
      new MutationObserver(read).observe(root, { attributes: true, attributeFilter: ['class'] });
      // how wide the tool's buttons are, with their words and without; the window's own are beside them
      const size = () => {
        if (!innerWidth || !metaEl.offsetWidth) return;
        const c = root.classList,
          was = c.contains('tight'),
          inTabs = c.contains('in-tabs'),
          sep = metaEl.querySelector('.win-sep');
        const at = () =>
          // (over the left one of two there are none)
          (sep?.offsetWidth ? sep.getBoundingClientRect().left - 10 : metaEl.getBoundingClientRect().right)
          - metaEl.getBoundingClientRect().left;
        c.add('sizing', 'in-tabs');
        c.remove('tight');
        const wide = at();
        c.add('tight');
        const small = at();
        c.toggle('tight', was);
        c.toggle('in-tabs', inTabs);
        void metaEl.offsetWidth;
        c.remove('sizing');
        if (Math.abs(wide - meta) < 1 && Math.abs(small - metaTight) < 1) return;
        meta = wide;
        metaTight = small;
        read();
        layout();
      };
      new ResizeObserver(size).observe(metaEl);
      // what stands at the lower left (tabs.css) keeps clear of the tool's own bar at the bottom: beside it, or above it
      // where there is no room beside
      const extra = where.querySelector('.sh-tabs, .crumbs'),
        dock = extra && document.querySelector('.dock-row, .dock, .pill');
      if (dock) {
        const clear = () => {
          const r = dock.getBoundingClientRect(),
            low = r.width && r.bottom > innerHeight - 100;
          const above = low && r.left < 200;
          knob.classList.toggle('above', above);
          root.style.setProperty('--dock-x', (low && !above ? r.left : innerWidth) + 'px');
          root.style.setProperty('--extra-y', (above ? r.top - 48 : innerHeight - 56) + 'px');
        };
        const eye = new ResizeObserver(clear);
        [dock, extra, root].forEach((x) => eye.observe(x));
        dock.addEventListener('transitionend', clear);
      }
      size();
      read();
      document.fonts.addEventListener('loadingdone', () => {
        size();
        layout();
      });
    }

    // ---------- which window is in use ----------
    let backward = 0;
    // on the way from one window to the next, neither is for a moment
    function front(on) {
      clearTimeout(backward);
      if (on) bar?.classList.add('front');
      else backward = setTimeout(() => bar?.classList.remove('front'), T1 + 20);
    }

    // ---------- two side by side ----------
    let seam, knob, grown;
    function halves(before) {
      const half = halfOf();
      root.classList.toggle('in-left', half === 'l');
      root.classList.toggle('in-right', half === 'r');
      bar.classList.toggle('aside', !!half && (half === 'r') !== !!state.right);
      strip.classList.toggle('mate', half === 'r');
      // alone in the window again: once this page has drawn itself over all of it, DotAny lets go of what lies there
      if (before === 'l' && !half) {
        const late = setTimeout(() => grown?.(), 80);
        grown = () => {
          grown = null;
          clearTimeout(late);
          onScreen(() => say({ wide: true }));
        };
      }
    }
    // the seam is held; pushed all the way to a side, that side's page is about to go
    function seamHeld({ on, gone }) {
      root.classList.toggle('seam-held', !!on);
      root.classList.toggle('going', !!on && !!gone && gone === halfOf());
    }

    // ---------- what letting go would do ----------
    let over_ = null;
    const SIGNS = {
      松开以打开文件: 'open',
      松开以并排查看: 'beside',
      松开以添加文件: 'putin',
      松开以载入字幕: 'subs',
      松开以插入当前页: 'picture',
    };
    // its picture over its words
    function sign(words) {
      const d = el('div', 'drop-to');
      d.innerHTML = icon(SIGNS[words]);
      d.append(el('p', 'drop-text', T(words)));
      return d;
    }
    // the family's drop sheet, over the page or over the half of it that would be taken
    function sheetFor(key, words, side) {
      if (over_?.key === key) return;
      if (over_) {
        const was = over_;
        over_ = null;
        was.classList.remove('on');
        setTimeout(() => was.remove(), T1);
      }
      if (!key) return;
      const v = (over_ = el('div', 'drop-view part' + (side ? ' at-' + side : '')));
      v.key = key;
      v.append(sign(words));
      document.body.append(v);
      void v.offsetWidth;
      v.classList.add('on');
    }
    // Most of the page opens the file, a small part at the right opens it beside. The part under the pointer has the edge
    // and the full-size words, and the small one grows to the half it would take
    function zones(words, side, to) {
      const key = `zones ${words} ${side}`;
      if (over_?.key !== key) {
        sheetFor(key, words);
        const a = el('div', 'zone open'),
          b = el('div', 'zone beside');
        a.append(over_.firstChild);
        b.append(sign('松开以并排查看'));
        over_.classList.add('zones');
        over_.style.setProperty('--side', side + 'px');
        over_.append(a, b);
      }
      over_.classList.toggle('to-side', to);
    }
    // a window held over a side of this one
    function ghost(side) {
      const half = halfOf();
      if (!side || (half && half !== side)) sheetFor(null);
      else sheetFor('half ' + side, '松开以并排查看', half ? '' : side);
    }

    // ---------- files held over the window ----------
    // Onto a tab they go into that file, beside the tabs they open. A tab they are held on comes to the front, and there
    // they can be let go at the place they are for.
    const PICTURE = /\.(png|jpe?g|gif|webp|svg|bmp)$/i,
      SUBS = /\.(srt|vtt|ass|ssa)$/i;
    const samePath = (a, b) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
    // each tool that takes files into its own: what is said, and which files
    const TAKES = {
      text: ['', (p, t) => PICTURE.test(p) && /\.(md|docx)$/i.test(t.name)],
      slides: ['松开以插入当前页', (p) => /\.(png|jpe?g|gif|bmp)$/i.test(p)],
      archive: ['松开以添加文件', (p, t) => !samePath(p, t.path)],
      video: ['松开以载入字幕', (p) => SUBS.test(p)],
    };
    const takes = (t, files) =>
      !!t && !!TAKES[t.tool] && files.length > 0 && files.every((p) => TAKES[t.tool][1](p, t));
    let held_ = null;
    function letGo() {
      const c = held_;
      held_ = null;
      sheetFor(null);
      if (!c) return;
      clearTimeout(c.spring);
      c.hot?.el.classList.remove('hot');
      c.line.classList.remove('on');
      setTimeout(() => c.line.remove(), T1);
      add.classList.remove('hot');
      bar.classList.remove('carrying');
      tabs.forEach((t) => t.el.classList.remove('takes'));
      if (state.via === me) say({ landed: true });
    }
    // The page's drop sheet asks here first. false: this has nothing to do with the tabs, and the page does what it does
    // without them. After a drop, 'open': the files open as they do from its Open…; { after }: they go into its file,
    // below that part of it if there is one; true: it is seen to.
    function carried(type, p) {
      if (!bar || state.apart || full || (me !== 0 && root.classList.contains('is-empty'))) {
        letGo();
        return false;
      }
      if (type === 'leave') {
        letGo();
        return false;
      }
      if (type === 'enter') {
        letGo();
        hidePeek();
        shut();
        held_ = { files: p?.paths || [], via: state.via === me && me !== 0, line: el('i', 'put') };
        document.body.append(held_.line);
        bar.classList.add('carrying');
        tabs.forEach((t) => t.el.classList.toggle('takes', takes(t, held_.files)));
      }
      const c = held_;
      if (!c || !p?.position) return false;
      const to = over(p.position.x / scale(), p.position.y / scale());
      if (type !== 'drop') return !!to;
      const files = p.paths?.length ? p.paths : c.files;
      letGo();
      if (!to || !files.length) return !!to;
      if (to.t && to.t.id !== me) say({ put: to.t.id, paths: files });
      else if (to.t) return { after: to.after };
      else if (to.beside) say({ open: files, beside: true });
      else if (me === 0) say({ open: files });
      else return 'open';
      return true;
    }
    function over(x, y) {
      const c = held_,
        half = halfOf(),
        within = (r) => x >= r.left && x < r.right && y >= r.top - 10 && y < r.bottom + 10;
      let hot = null,
        plus = false,
        to = null;
      if (y < STRIP) {
        c.via = false;
        if (within(strip.getBoundingClientRect()))
          hot = tabs.find((t) => t !== home && takes(t, c.files) && within(t.el.getBoundingClientRect())) || null;
        if (hot) to = { t: hot };
        else {
          plus = half !== 'r';
          to = { open: true };
        }
      } else if (me !== 0) {
        const t = mineOf(),
          can = takes(t, c.files);
        if (c.via && can) to = { t, x, y };
        else {
          c.via = false;
          // a page by itself opens what is let go on it; an archive adds it and a film loads its words
          const into = can && ['archive', 'video'].includes(t.tool),
            here = c.files.some((p) => samePath(p, t?.path));
          if (half === 'r' && !into && !here) to = { beside: true };
          else {
            const two = !half && innerWidth >= WIDE && !here,
              side = Math.round(Math.max(168, Math.min(320, innerWidth * 0.26)));
            c.beside = two && x > (c.beside ? innerWidth / 2 : innerWidth - side - 18);
            to = c.beside ? { beside: true } : into ? { t } : { open: true };
            if (two) to.zones = [into ? TAKES[t.tool][0] : '松开以打开文件', side, c.beside];
            else if (into) Object.assign(to, { x, y });
          }
        }
      }
      // held on a tab that takes it, that tab comes to the front
      if (hot) c.via = hot.id === me;
      if (!to?.zones) c.beside = false;
      if (hot !== (c.hot || null)) {
        c.hot?.el.classList.remove('hot');
        clearTimeout(c.spring);
        c.hot = hot;
        if (hot) {
          hot.el.classList.add('hot');
          if (hot.id !== state.active) c.spring = setTimeout(() => say({ spring: hot.id }), T3);
        }
      }
      add.classList.toggle('hot', plus);
      const on = to?.t && to.x != null,
        line = on && to.t.tool === 'text' && gap(y);
      if (line) {
        to.after = line.after;
        Object.assign(c.line.style, {
          left: line.x + 'px',
          width: line.w + 'px',
          transform: `translateY(${line.y}px)`,
        });
      }
      c.line.classList.toggle('on', !!line);
      if (to?.zones) zones(...to.zones);
      else if (to?.beside) sheetFor('beside', '松开以并排查看');
      else if (y >= STRIP && to?.open) sheetFor('open', '松开以打开文件');
      else if (on && !line && TAKES[to.t.tool][0]) sheetFor('in', TAKES[to.t.tool][0]);
      else sheetFor(null);
      return to;
    }
    // between which two parts of a document
    function gap(y) {
      const pm = document.querySelector('.ProseMirror');
      if (!pm) return null;
      const list = [...pm.children].map((e) => [e, e.getBoundingClientRect()]).filter(([, r]) => r.height);
      if (!list.length) return null;
      let i = list.findIndex(([, r]) => y < r.top + r.height / 2);
      if (i < 0) i = list.length;
      i = Math.max(1, i);
      const [e, r] = list[i - 1],
        b = list[i];
      return { after: e, x: r.left, w: r.width, y: b ? (r.bottom + b[1].top) / 2 : r.bottom + 14 };
    }
    window.__DOTANY_TABS__.carried = carried;

    // ---------- a look at a tab before going to it ----------
    let peek = null,
      soon = 0,
      note;
    const PEEK_W = 264,
      PIC_H = 158;
    const NAMES = { model: '3D', pdf: 'PDF' };
    function peekSoon(t) {
      clearTimeout(soon);
      if (held_ || held || pop || opened || root.classList.contains('seam-held')) return;
      if (t.id === state.active) {
        if (peek) peekLeave();
        return;
      }
      // long enough that a pointer on its way past, or to a click, doesn't bring one up
      soon = setTimeout(() => showPeek(t), peek ? 60 : T2);
    }
    function peekLeave() {
      clearTimeout(soon);
      soon = setTimeout(hidePeek, 120);
    }
    function hidePeek() {
      clearTimeout(soon);
      const p = peek;
      if (!p) return;
      peek = null;
      p.card.classList.remove('on');
      setTimeout(() => p.card.remove(), T2);
    }
    function showPeek(t) {
      if (peek?.id === t.id || !t.el.isConnected || t.id === state.active) return;
      const tab = t.el.getBoundingClientRect(),
        old = peek,
        card = old?.card || el('div', 'peek');
      if (!old) {
        card.append(el('i', 'pic'), el('b'), el('span'));
        document.body.append(card);
      }
      const [pic, name] = card.children;
      note = card.children[2];
      pic.style.cssText = `height: ${PIC_H}px`;
      pic.innerHTML = icon(t.tool);
      name.textContent = t.name;
      const tool = 'DotAny ' + (NAMES[t.tool] || t.tool[0].toUpperCase() + t.tool.slice(1));
      note.textContent = [t.edited && T('未保存'), t.from ? T('来自「{name}」', { name: t.from }) : tool]
        .filter(Boolean)
        .join(' · ');
      const x = Math.max(8, Math.min(tab.left - 6, innerWidth - PEEK_W - 8));
      card.style.transform = `translate(${x}px, ${tab.bottom + 8}px)`;
      peek = { id: t.id, card };
      if (!old) {
        void card.offsetWidth;
        card.classList.add('on');
      }
      say({ peek: t.id });
    }
    // the picture of it, as its own page looked when it was last left
    function showLook({ id, look }) {
      if (!peek || peek.id !== id || !look?.src) return;
      const pic = peek.card.firstChild,
        p = el('i', 'shot');
      Object.assign(p.style, {
        backgroundImage: `url("${look.src}")`,
        backgroundSize: `${look.w * look.k}px ${look.h * look.k}px`,
        backgroundPosition: `${look.ox}px ${look.oy}px`,
      });
      pic.style.background = look.ground;
      // what the picture has beside what is to be seen (the top bar's place) stays out
      const edge = (n) => Math.max(0, n) + 'px';
      p.style.clipPath = `inset(${edge(look.oy + STRIP * look.k)} 0 0 0)`;
      pic.replaceChildren(p);
    }
    // This page is about to go out of sight: its bars step aside, and what of it a small picture shows is worked out. A
    // picture, a slide, a film, a model: the whole of it, in the middle. Words, rows and pages: as wide as they are, from
    // the line they were left at.
    function pictured() {
      if (me === 0 || root.classList.contains('is-empty')) {
        say({ look: null });
        return;
      }
      const tool = mineOf()?.tool || window.__DOTANY_TABS__.name.replace(/^DotAny /, '').toLowerCase(),
        W = PEEK_W - 12,
        H = PIC_H,
        F = innerWidth,
        G = innerHeight;
      const seen = (e) => {
        const b = e?.getBoundingClientRect();
        if (!b?.width) return null;
        const x = Math.max(0, b.left),
          y = Math.max(STRIP, b.top),
          at = { x, y, w: Math.min(F, b.right) - x, h: Math.min(G, b.bottom) - y };
        return at.w > 0 && at.h > 0 ? at : null;
      };
      const most = (q) =>
        [...document.querySelectorAll(q)]
          .map(seen)
          .filter(Boolean)
          .sort((a, b) => b.w * b.h - a.w * a.h)[0];
      const ground =
        [document.querySelector('#stage'), document.body, root]
          .filter(Boolean)
          .map((e) => getComputedStyle(e).backgroundColor)
          .find((c) => !/, 0\)$|transparent/.test(c)) || '';
      const whole = (b, m) => {
        const k = Math.min(1, (W - 2 * m) / b.w, (H - 2 * m) / b.h);
        return { k, ox: (W - b.w * k) / 2 - b.x * k, oy: (H - b.h * k) / 2 - b.y * k };
      };
      const top = (b, m, widest = F) => {
        const k = Math.min(1, W / (Math.min(b.w, widest) + 2 * m));
        return { k, ox: (m - b.x) * k, oy: -Math.max(STRIP, b.y - m) * k };
      };
      const everything = { x: 0, y: STRIP, w: F, h: G - STRIP };
      const film = () => {
        const v = document.querySelector('video'),
          b = v?.getBoundingClientRect();
        if (!v?.videoWidth || !b.width) return whole(everything, 0);
        const k = Math.min(b.width / v.videoWidth, b.height / v.videoHeight),
          w = v.videoWidth * k,
          h = v.videoHeight * k;
        return whole({ x: b.left + (b.width - w) / 2, y: b.top + (b.height - h) / 2, w, h }, 0);
      };
      const book = () => {
        const pic = most('.page img');
        return pic ? whole(pic, 8) : top(most('.page') || everything, 20);
      };
      const at = {
        video: film,
        books: book,
        '3d': () => whole(everything, 0),
        model: () => whole(everything, 0),
        molecule: () => whole(everything, 0),
        audio: () => whole(everything, 0),
        image: () => whole(most('.photo') || everything, 8),
        slides: () => whole(most('.pg.cur .slide') || most('.slide') || everything, 8),
        pdf: () => top(most('.pg') || everything, 0),
        text: () => top(seen(document.querySelector('.ProseMirror')) || everything, 28, 640),
        archive: () => top(most('.ar-list') || everything, 12, 520),
      }[tool];
      root.classList.add('peeked');
      const look = { ...(at ? at() : top(everything, 0, 640)), ground, w: F, h: G };
      // its bars are gone from the picture too
      setTimeout(() => say({ look }), 60);
    }
    const unpeeked = () => root.classList.remove('peeked');

    // ---------- shut by mistake ----------
    // A card at the lower right keeps what was just shut, and leaves by itself; it stays while the pointer is on it.
    // Several stand behind one another, the last one in front. DotAny counts the time.
    let bin,
      deck = [];
    function cards(now, anew) {
      const list = state.apart || full || halfOf() === 'l' ? [] : state.shut || [];
      if (anew) deck.splice(0).forEach((d) => d.c.remove());
      // tabs that go together come onto one card one after the other: it is drawn anew, where it is
      const more = deck.filter((d) => list.some((s) => s.n === d.n && s.count !== d.count));
      if (more.length) {
        now = true;
        deck = deck.filter((d) => !more.includes(d));
        more.forEach((d) => d.c.remove());
      }
      const gone = deck.filter((d) => !list.some((s) => s.n === d.n));
      if (gone.length) {
        deck = deck.filter((d) => !gone.includes(d));
        gone.forEach((d) => {
          d.c.classList.remove('on');
          d.c.inert = true;
          setTimeout(() => d.c.remove(), T2);
        });
      }
      const fresh = list.filter((s) => !deck.some((d) => d.n === s.n));
      fresh.forEach((s) => {
        const c = el('div', 'toast shut-card'),
          one = s.count === 1,
          pic = el('i', 'pic'),
          text = el('span', 'said'),
          back = el('button', 'btn soft', T('重新打开')),
          x = el('button', 'x');
        pic.innerHTML = icon(one ? s.tool : 'hub');
        text.append(el('b', '', one ? s.name : T('{n} 个标签页', { n: s.count })), el('small', '', T('已关闭')));
        x.innerHTML = icon('close');
        x.setAttribute('aria-label', T('关闭'));
        [back, x].forEach((b) => {
          b.type = 'button';
          b.addEventListener('mousedown', (e) => e.preventDefault());
        });
        back.addEventListener('click', () => say({ reopen: s.n }));
        x.addEventListener('click', () => say({ bin: null }));
        c.addEventListener('pointerenter', () => say({ bin: true }));
        c.addEventListener('pointerleave', () => say({ bin: false }));
        c.setAttribute('role', 'status');
        c.append(pic, text, back, x);
        bin.append(c);
        deck.push({ n: s.n, count: s.count, c, wide: Math.ceil(c.getBoundingClientRect().width / 0.97) });
        if (now) c.classList.add('still');
        void c.offsetWidth;
      });
      if (gone.length || fresh.length) fan();
      if (now) requestAnimationFrame(() => fresh.length && deck.forEach((d) => d.c.classList.remove('still')));
    }
    // a bar of the tool's own under the card's place: the card stands above it
    function low() {
      return [380, 200, 40].some((r) => {
        for (const e of document.elementsFromPoint(Math.max(8, innerWidth - r), innerHeight - 44))
          if (!bin.contains(e) && parseFloat(getComputedStyle(e).borderTopLeftRadius) >= 14 && e.offsetHeight < 80)
            return true;
        return false;
      });
    }
    function fan() {
      if (!deck.length) return;
      bin.classList.toggle('high', low());
      deck.forEach((d, i) => {
        const j = deck.length - 1 - i;
        d.c.inert = j > 0;
        d.c.classList.toggle('back', j > 0);
        d.c.classList.add('on');
        Object.assign(d.c.style, {
          transform: `translateY(${-9 * j}px) scale(${1 - 0.05 * j})`,
          zIndex: 9 - j,
          width: deck.at(-1).wide + 'px',
        });
      });
    }

    // ---------- two of a kind ----------
    // Beside its own kind a page moves with the other one, and where both say things, what they say differently is
    // marked. Each page sends the other what it says and marks its own side of what comes out the same on both.
    const SCROLLS = { text: '.scroll', pdf: '#stage', sheets: '#sheetStage' };
    let tied = null;
    function tie() {
      const half = halfOf(),
        tool = mineOf()?.tool,
        shows = half === 'r' || me === state.active,
        same = !!half && shows && !!state.same && !!(SCROLLS[tool] || tool === 'image');
      // the left half's page changes with its tab, and the new one is told everything again
      const key = same ? tool + half : '';
      if (key === (tied?.key || '')) return;
      tied?.end();
      tied = null;
      knob.classList.remove('on');
      if (same) tied = together(key, tool, half);
    }
    function together(key, tool, half) {
      const off = new AbortController(),
        stage = document.querySelector(SCROLLS[tool] || '#stage'),
        side = half === 'r' ? 1 : 0,
        peer = (m) => say({ peer: m }),
        smooth = () => (calm.matches ? 'auto' : 'smooth');
      const on = (type, f, o = {}) => stage?.addEventListener(type, f, { signal: off.signal, passive: true, ...o });
      const talks = tool === 'text' || tool === 'sheets';
      let linked = true,
        echo = null,
        spots = [],
        at = -1,
        wait = 0,
        due = 0;

      // moving together
      const where = () => ({
        top:
          tool === 'sheets' ? stage.scrollTop : stage.scrollTop / Math.max(1, stage.scrollHeight - stage.clientHeight),
        left: tool === 'sheets' ? stage.scrollLeft : null,
      });
      const follow = (p) => {
        const most = stage.scrollHeight - stage.clientHeight,
          to = Math.max(0, Math.min(Math.round(tool === 'sheets' ? p.top : p.top * most), most));
        if (Math.abs(stage.scrollTop - to) >= 1) {
          echo = to;
          stage.scrollTop = to;
        }
        if (p.left != null && Math.abs(stage.scrollLeft - p.left) >= 1) {
          echo = to;
          stage.scrollLeft = p.left;
        }
      };
      if (SCROLLS[tool])
        on('scroll', () => {
          if (!linked) return;
          // moved by the other one
          if (echo != null && Math.abs(stage.scrollTop - echo) < 2) {
            echo = null;
            return;
          }
          if (due) return;
          due = requestAnimationFrame(() => {
            due = 0;
            peer({ scroll: where() });
          });
        });
      else {
        // a picture has no scroll: what the hand does on one is done on the other, at the same spot of it
        const spot = (e) => {
          const r = stage.getBoundingClientRect();
          return {
            type: e.type,
            x: (e.clientX - r.x) / r.width,
            y: (e.clientY - r.y) / r.height,
            o: {
              button: e.button,
              buttons: e.buttons,
              ctrlKey: e.ctrlKey,
              deltaX: e.deltaX,
              deltaY: e.deltaY,
              pointerId: e.pointerId,
            },
          };
        };
        const tell = (e) => {
          if (linked && e.isTrusted && (e.type !== 'pointermove' || e.buttons)) peer({ hand: spot(e) });
        };
        ['wheel', 'pointerdown', 'pointermove', 'pointerup', 'pointercancel'].forEach((type) => on(type, tell));
      }
      const hand = ({ type, x, y, o }) => {
        const r = stage.getBoundingClientRect(),
          init = {
            ...o,
            bubbles: true,
            cancelable: true,
            isPrimary: true,
            clientX: r.x + x * r.width,
            clientY: r.y + y * r.height,
          };
        const E = type === 'wheel' ? WheelEvent : PointerEvent;
        // a pointer that is only on the other page can't be held here
        const own = Element.prototype.setPointerCapture;
        Element.prototype.setPointerCapture = () => {};
        try {
          stage.dispatchEvent(new E(type, init));
        } finally {
          Element.prototype.setPointerCapture = own;
        }
      };

      // what is different
      const mine = tool === 'sheets' ? new Map() : { list: [], text: [] },
        theirs = tool === 'sheets' ? new Map() : { text: null };
      let sheet = '',
        drawn = new Map();
      const read = () => {
        if (tool === 'text') {
          mine.list = [...document.querySelectorAll('.ProseMirror :is(p, h1, h2, h3, h4, h5, h6, pre, img)')];
          // a picture is compared by what it is
          const text = mine.list.map((e) => (e.matches('img') ? `\uFFFC${e.alt} ${e.src.length}` : e.textContent));
          if (mine.sent !== undefined && text.length === mine.text.length && text.every((s, i) => s === mine.text[i]))
            return;
          mine.text = text;
          mine.sent = true;
          // a very long document is not sent whole over and over
          if (text.reduce((n, s) => n + s.length, 0) < 2e6) peer({ words: text });
          return;
        }
        // a sheet draws only the rows and columns in sight, so what has been drawn is kept: a cell differs once both
        // sides of it are known
        sheet =
          document.querySelector('.sh-tabs :is([aria-selected="true"], [aria-pressed="true"], .on)')?.textContent || '';
        drawn = new Map();
        const news = [];
        for (const row of document.querySelectorAll('.sh-row')) {
          const no = row.querySelector('.sh-no')?.textContent;
          for (const c of row.querySelectorAll('.sh-c')) {
            const k = `${sheet}|${no}|${c.style.left}`;
            drawn.set(k, c);
            if (mine.get(k) === c.textContent) continue;
            mine.set(k, c.textContent);
            news.push([k, c.textContent]);
          }
        }
        if (news.length) peer({ cells: news });
      };
      const compare = () => {
        if (!talks || off.signal.aborted) return;
        read();
        spots = tool === 'text' ? words() : cells();
        at = -1;
        paint();
      };
      // the words of two documents, part by part: those both have stand together, the rest are compared in their order
      function words() {
        if (!theirs.text) return [];
        const said = side ? [theirs.text, mine.text] : [mine.text, theirs.text],
          el_ = (s, i) => (s === side ? mine.list[i] : null);
        let [A, B] = said,
          head = 0,
          tail = 0;
        while (head < A.length && head < B.length && A[head] === B[head]) head++;
        while (tail < A.length - head && tail < B.length - head && A.at(-1 - tail) === B.at(-1 - tail)) tail++;
        A = A.slice(head, A.length - tail);
        B = B.slice(head, B.length - tail);
        const spots = [],
          marks = [];
        const mark = (e, from, to) => {
          if (!e || from >= to || e.matches('img')) return;
          const walk = document.createTreeWalker(e, 4),
            r = document.createRange();
          let n,
            k = 0,
            open = false;
          while ((n = walk.nextNode())) {
            const end = k + n.data.length;
            if (!open && from < end) {
              r.setStart(n, from - k);
              open = true;
            }
            if (open && to <= end) {
              r.setEnd(n, to - k);
              marks.push(r);
              return;
            }
            k = end;
          }
        };
        let ga = [],
          gb = [];
        const flush = () => {
          for (let n = 0; n < Math.max(ga.length, gb.length); n++) {
            const x = ga[n],
              y = gb[n],
              s = x == null ? '' : A[x],
              t = y == null ? '' : B[y];
            let p = 0,
              q = 0;
            if (x != null && y != null) {
              while (p < Math.min(s.length, t.length) && s[p] === t[p]) p++;
              while (q < Math.min(s.length, t.length) - p && s.at(-1 - q) === t.at(-1 - q)) q++;
            }
            const own = side ? y : x,
              e = own == null ? null : el_(side, head + own);
            mark(e, p, (side ? t : s).length - q);
            if (s || t) spots.push({ e });
          }
          ga = [];
          gb = [];
        };
        // too much for a table of all with all: compared in their order
        if (A.length * B.length > 4e6) {
          ga = A.map((_, i) => i);
          gb = B.map((_, i) => i);
        } else {
          const L = Array.from({ length: A.length + 1 }, () => new Int32Array(B.length + 1));
          for (let i = A.length - 1; i >= 0; i--)
            for (let j = B.length - 1; j >= 0; j--)
              L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
          let i = 0,
            j = 0;
          while (i < A.length || j < B.length) {
            if (i < A.length && j < B.length && A[i] === B[j]) {
              flush();
              i++;
              j++;
            } else if (j >= B.length || (i < A.length && L[i + 1][j] >= L[i][j + 1])) ga.push(i++);
            else gb.push(j++);
          }
        }
        flush();
        CSS.highlights?.set('differs', new Highlight(...marks));
        return spots;
      }
      function cells() {
        drawn.forEach((c, k) => c.classList.toggle('differs', theirs.has(k) && theirs.get(k) !== mine.get(k)));
        const spots = [];
        for (const [k, x] of mine) {
          const [page, no, left] = k.split('|');
          if (page === sheet && theirs.has(k) && theirs.get(k) !== x)
            spots.push({ k, e: drawn.get(k), row: +no, x: parseFloat(left) });
        }
        return spots.sort((a, b) => a.row - b.row || a.x - b.x);
      }
      const later = () => {
        clearTimeout(wait);
        wait = setTimeout(compare, 200);
      };
      if (talks) {
        const eye = new MutationObserver(later);
        eye.observe(document.querySelector(tool === 'text' ? '.ProseMirror' : '#sheetStage') || document.body, {
          subtree: true,
          childList: true,
          characterData: true,
        });
        off.signal.addEventListener('abort', () => eye.disconnect());
      }
      const go = (n) => {
        const spot = spots[n];
        if (!spot) return;
        const e = tool === 'sheets' ? drawn.get(spot.k) : spot.e;
        if (!e) {
          if (spot.row)
            stage.scrollTo({ top: Math.max(0, (spot.row - 2) * 30 - stage.clientHeight / 2), behavior: smooth() });
          return;
        }
        const r = e.getBoundingClientRect(),
          q = stage.getBoundingClientRect();
        if (r.top < q.top + 120 || r.bottom > q.bottom - 80)
          stage.scrollTo({ top: stage.scrollTop + r.top - q.top - q.height / 2, behavior: smooth() });
        if (calm.matches) return;
        const blue = getComputedStyle(root).getPropertyValue('--c-blue');
        e.animate(
          [
            { backgroundColor: 'transparent' },
            { backgroundColor: `color-mix(in srgb, ${blue} 30%, transparent)`, offset: 0.3 },
            { backgroundColor: 'transparent' },
          ],
          { duration: T3 * 2, easing: 'cubic-bezier(.2,.7,.2,1)' }
        );
      };

      // the small bar at the seam, in the right one
      const link = el('button', 'tb'),
        next = el('button', 'tb count');
      link.type = next.type = 'button';
      const paint = () => {
        link.innerHTML = icon('link');
        link.append(T(tool === 'image' ? '同步缩放' : '同步滚动'));
        link.setAttribute('aria-pressed', String(linked));
        next.hidden = !talks || (tool === 'text' && !theirs.text);
        next.disabled = !spots.length;
        next.replaceChildren(spots.length ? T('{n} 处差异', { n: spots.length }) : T('无差异'));
        if (spots.length) next.insertAdjacentHTML('beforeend', icon('next'));
      };
      if (side) {
        paint();
        knob.replaceChildren(link, next);
        [link, next].forEach((b) => b.addEventListener('mousedown', (e) => e.preventDefault()));
        knob.classList.toggle('high', ['image', 'pdf'].includes(tool));
        knob.classList.add('on');
        link.addEventListener('click', () => {
          linked = !linked;
          paint();
          peer({ linked });
          if (linked && SCROLLS[tool]) peer({ ask: true });
        });
        next.addEventListener('click', () => {
          at = (at + 1) % spots.length;
          go(at);
          peer({ go: at });
        });
      }
      const me_ = {
        key,
        paint: () => side && paint(),
        hear(m) {
          if (m.hello) {
            // the other one is new: it hears all of this one again
            if (tool === 'sheets') {
              theirs.clear();
              if (mine.size) peer({ cells: [...mine] });
            } else if (tool === 'text') mine.sent = undefined;
            if (side) peer({ linked });
            if (m.hello === 1) peer({ hello: 2 });
            later();
          } else if (m.scroll && linked) follow(m.scroll);
          else if (m.ask) peer({ scroll: where() });
          else if (m.hand && linked) hand(m.hand);
          else if (m.linked != null && !side) linked = m.linked;
          else if (m.words) {
            theirs.text = m.words;
            later();
          } else if (m.cells) {
            m.cells.forEach(([k, x]) => theirs.set(k, x));
            later();
          } else if (m.go != null) go(m.go);
        },
        end() {
          off.abort();
          clearTimeout(wait);
          cancelAnimationFrame(due);
          CSS.highlights?.delete('differs');
          document.querySelectorAll('.differs').forEach((e) => e.classList.remove('differs'));
        },
      };
      peer({ hello: 1 });
      if (talks) compare();
      return me_;
    }

    // ---------- the start ----------
    function start() {
      bar = el('div', 'top still' + (me === 0 ? ' bare' : ''));
      strip = el('div', 'tabs');
      pill = el('i', 'pl');
      add = el('span', 'add');
      const plus = el('button', 'tb');
      plus.type = 'button';
      plus.innerHTML = icon('plus');
      plus.setAttribute('aria-label', T('新建或打开'));
      plus.title = T('新建或打开');
      plus.addEventListener('mousedown', (e) => e.preventDefault());
      plus.addEventListener('click', () => addMenu(plus));
      add.append(plus);
      strip.append(pill, add);
      bar.append(strip);
      if (me === 0) bar.setAttribute('data-tauri-drag-region', '');
      veil = el('div', 'veil');
      seam = el('div', 'seam');
      seam.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        hidePeek();
        say({ seam: true });
      });
      seam.addEventListener('dblclick', () => say({ middle: true }));
      knob = el('div', 'knob');
      bin = el('div', 'bin');
      document.body.append(bar, seam, knob, bin, veil);
      home = makeTab(0);
      tabs = [home];
      strip.addEventListener(
        'wheel',
        (e) => {
          scroll += e.deltaY + e.deltaX;
          layout(true, true);
        },
        { passive: true }
      );
      take(state, true);
      addEventListener('resize', () => {
        hidePeek();
        layout(true);
        fan();
        grown?.();
      });
      addEventListener(
        'pointerdown',
        (e) => {
          if (pop && !pop.contains(e.target) && !add.contains(e.target)) shut();
        },
        true
      );
      addEventListener('blur', () => {
        shut();
        hidePeek();
      });
      addEventListener(
        'keydown',
        (e) => {
          if (e.key === 'Escape') shut();
          // the Mac: Control-Tab as everywhere, Shift-Command-T, and Command-W is the menu bar's
          const t = e.key.toLowerCase() === 't';
          if (state.apart || !(mac && t ? e.metaKey : e.ctrlKey) || e.altKey || (mac && full)) return;
          const at = tabs.findIndex((t) => t.id === state.active);
          if (e.key === 'Tab') {
            hidePeek();
            e.preventDefault();
            e.stopPropagation();
            say({ activate: tabs[(at + (e.shiftKey ? tabs.length - 1 : 1)) % tabs.length].id, scroll });
          } else if (e.key.toLowerCase() === 'w' && !e.shiftKey && !mac) {
            e.preventDefault();
            e.stopPropagation();
            if (me !== 0) say({ close: me });
          } else if (t && e.shiftKey && state.shut?.length) {
            e.preventDefault();
            e.stopPropagation();
            say({ reopen: null });
          }
        },
        true
      );
      if (me !== 0) meet();
      // the Mac: a click on the row of a window that isn't in front does what it says at once, as in a tool's top bar
      else if (mac) {
        const event = 'dotany-first-click',
          tell = () =>
            I.invoke('plugin:event|emit', {
              event,
              payload: { label, rects: root.classList.contains('in-tabs') ? [[0, 0, innerWidth, STRIP]] : [] },
            });
        new MutationObserver(tell).observe(root, { attributes: true, attributeFilter: ['class'] });
        addEventListener('resize', tell);
        tell();
      }
      document.fonts.ready.then(() => layout(true));
      // in another language
      new MutationObserver(() => {
        plus.title = T('新建或打开');
        plus.setAttribute('aria-label', plus.title);
        tabs.forEach((t) => t.end?.setAttribute('aria-label', T('关闭标签页')));
        cards(true, true);
        tied?.paint();
      }).observe(root, { attributes: true, attributeFilter: ['lang'] });
    }

    Promise.all([
      on('tabs', (msg) => {
        if (msg.scroll != null) scroll = msg.scroll;
        const change = () => (msg.show ? come(msg) : take(msg.state));
        if (msg.show) unpeeked();
        if (msg.show) cover(!!msg.covered, true);
        // tabs turned on or off, on DotAny's own page: one look goes over into the other
        if (
          me === 0
          && laid
          && !!msg.state.apart !== !!state.apart
          && document.startViewTransition
          && !document.hidden
          && !matchMedia('(prefers-reduced-motion: reduce)').matches
        ) {
          // one cut short by the next says so by rejecting, which is no error
          const t = document.startViewTransition(change);
          [t.ready, t.finished].forEach((x) => x.catch(() => {}));
        } else change();
        if (msg.show) onScreen(() => say({ drawn: msg.show }));
      }),
      on('tabs-cover', (msg) => cover(msg.on, msg.now)),
      on('tabs-seen', () => cover(false)),
      on('tabs-drag', drag),
      on('tabs-front', front),
      on('tabs-look', pictured),
      on('tabs-looked', unpeeked),
      // shut, but kept for a moment: nothing in it goes on sounding
      on('tabs-kept', () => {
        document.querySelectorAll('audio, video').forEach((m) => m.pause());
        dispatchEvent(new Event('dotany-kept'));
      }),
      on('tabs-page', (msg) => {
        if (msg.do === 'ghost') ghost(msg.side || '');
        else if (msg.do === 'held') seamHeld(msg);
        else if (msg.do === 'peer') tied?.hear(msg.peer);
        else if (msg.do === 'peek') showLook(msg);
        else if (msg.do === 'put') window.__DOTANY_TABS__.give?.(msg.paths);
      }),
      on('frame-state', (f) => {
        if (!!f.full === full) return;
        full = !!f.full;
        say({ full });
        take(state, true);
      }),
    ]).then(() => say({ page: true }));
    if (document.body) start();
    else addEventListener('DOMContentLoaded', start);
  }
})();
