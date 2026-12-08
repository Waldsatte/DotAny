// The small things every page of the app shares: its one sound and tap, its icons, how it builds buttons, and how it writes
// sizes, times and dates. Pages read it as `window.DotAnyKit`; under Node it is exported for the unit tests, with the
// parts that need a page (the sound) left out.
(function (root) {
  // ---- words for numbers ----
  const KB = 1024, MB = 1048576, GB = 1073741824;
  // a file's size: 0 KB for nothing, at least 1 KB for anything, one decimal below 10 MB and for gigabytes
  const sizeText = (b) => (!b ? '0 KB'
    : b >= GB ? (b / GB).toFixed(1) + ' GB'
    : b >= MB ? (b / MB).toFixed(b >= 10 * MB ? 0 : 1) + ' MB'
    : Math.max(1, Math.round(b / KB)) + ' KB');
  // a time in seconds as a player shows it: 3:07, or 1:02:07 past an hour
  const clock = (t) => {
    t = Math.max(0, t || 0);
    const h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, s = Math.floor(t % 60), ss = String(s).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
  };
  const two = (n) => String(n).padStart(2, '0');
  // 「11 月 19 日」 this year, 「2011 年 5 月 3 日」 any other; nothing for no time
  const dateText = (ms, now = Date.now()) => {
    if (!ms) return '';
    const d = new Date(ms), md = `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
    return d.getFullYear() === new Date(now).getFullYear() ? md : `${d.getFullYear()} 年 ${md}`;
  };
  // when a file was last opened: 刚刚 within the minute, 今天 or 昨天 with the time, else the date
  const whenText = (t, now = Date.now()) => {
    const d = new Date(t), n = new Date(now), day = 86400000;
    const start = new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime();
    const hm = two(d.getHours()) + ':' + two(d.getMinutes());
    if (t >= start) return now - t < 60000 ? '刚刚' : '今天 ' + hm;
    if (t >= start - day) return '昨天 ' + hm;
    return dateText(t, now);
  };

  // ---- small helpers ----
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  // text from a file or a person, made safe to put inside HTML and inside a quoted attribute
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // ---- icons: Lucide's (ISC), drawn at 24 and sized by the page's svg.i rule ----
  const icon = (inner) => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${inner}</svg>`;
  const p = (...ds) => ds.map((d) => `<path d="${d}"/>`).join('');
  const android = typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);
  // the ones many pages use; a page spreads these into its own table and adds its own
  const ICON = {
    back: icon(p('m15 18-6-6 6-6')),
    chevron: icon(p('m6 9 6 6 6-6')),
    up: icon(p('m18 15-6-6-6 6')),
    down: icon(p('m6 9 6 6 6-6')),
    x: icon(p('M18 6 6 18', 'm6 6 12 12')),
    check: icon(p('M20 6 9 17l-5-5')),
    search: icon(p('m21 21-4.34-4.34') + '<circle cx="11" cy="11" r="8"/>'),
    undo: icon(p('M9 14 4 9l5-5', 'M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11')),
    saveAs: icon(p('M4.226 20.925A2 2 0 0 0 6 22h12a2 2 0 0 0 2-2V8a2.4 2.4 0 0 0-.706-1.706l-3.588-3.588A2.4 2.4 0 0 0 14 2H6a2 2 0 0 0-2 2v3.127', 'M14 2v5a1 1 0 0 0 1 1h5', 'm5 11-3 3', 'm5 17-3-3h10')),
    play: icon(p('M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z')),
    pause: icon('<rect x="14" y="3" width="5" height="18" rx="1"/><rect x="5" y="3" width="5" height="18" rx="1"/>'),
    // the share icon follows the platform: iPhone's box and arrow; on Android Lucide share-2 (three dots)
    share: android
      ? icon('<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/>' + p('m8.59 13.51 6.83 3.98', 'm15.41 6.51-6.82 3.98'))
      : icon(p('M12 2v13', 'm16 6-4-4-4 4', 'M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8')),
  };

  const pure = { KB, MB, GB, sizeText, clock, dateText, whenText, clamp, esc, icon, p, ICON };
  if (typeof document === 'undefined') { module.exports = pure; return; }

  // ---- in a page ----
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
  const btn = (cls, html, label) => { const b = el('button', cls, html); b.type = 'button'; if (label) b.setAttribute('aria-label', label); return b; };

  // the app's one sound: a soft tik of filtered noise, synthesized. It follows the setting as it is now, so a change in
  // settings is heard at once; one action through two handlers still makes one sound
  const tikSound = (() => {
    const CENTER = 2600, Q = 0.8, ATTACK = 0.001, DECAY = 0.014, PEAK = 0.09;
    let ctx = null, lastAt = -1;
    return () => {
      if (!root.DotAny.soundOn()) return;
      try {
        if (!ctx) ctx = new (root.AudioContext || root.webkitAudioContext)();
        if (ctx.state === 'suspended') ctx.resume();
        if (ctx.currentTime - lastAt < 0.04) return;
        lastAt = ctx.currentTime;
        const t = ctx.currentTime, len = Math.ceil((ATTACK + DECAY + 0.01) * ctx.sampleRate);
        const buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0);
        for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
        const src = ctx.createBufferSource(), fl = ctx.createBiquadFilter(), g = ctx.createGain();
        src.buffer = buf; fl.type = 'bandpass'; fl.frequency.value = CENTER; fl.Q.value = Q;
        g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(PEAK, t + ATTACK); g.gain.exponentialRampToValueAtTime(0.0001, t + ATTACK + DECAY);
        src.connect(fl).connect(g).connect(ctx.destination); src.start(t);
      } catch { /* no sound is always acceptable */ }
    };
  })();
  // the sound with a light tap of the phone's motor under it; one action through two handlers still taps once
  let buzzAt = -1;
  const tikTap = () => {
    const now = performance.now();
    if (now - buzzAt > 40) { buzzAt = now; root.DotAny.haptic(); }
    tikSound();
  };

  root.DotAnyKit = { ...pure, reduce, el, btn, tikSound, tikTap };
})(globalThis);
