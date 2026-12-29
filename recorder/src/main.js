// DotAny Recorder: every source of sound is a line of its own, the lit ones run together at the orange line in the middle,
// and what leaves it at the left is what is being recorded. The time is above, the buttons this moment needs below, and
// everything recorded so far always at the right. Everything around the work, from the top bar to the settings panel and
// the save card, is the family's shell (shared/web).
import { createShell } from '@dotany/web/shell.js';
import { el, root, reduce, store, icon, EASE, app as family } from '@dotany/web/shared.js';
import { T } from '@dotany/web/i18n.js';
import { os } from '@dotany/web/keys.js';
import { chips } from '@dotany/web/parts.js';
import { inkfall } from '@dotany/web/inkfall-input.js';
import { convertFileSrc } from '@tauri-apps/api/core';
import { LUCIDE } from './icons.js';
import * as own from './backend.js';
import { world, hear, forget, swell, level } from './ears.js';

// the tool's own words in other languages: src/lang/<code>.json, added to the family's (shared/web/lang) by createShell
import en from './lang/en.json';
// English is always here; every other language is loaded when chosen (shared/web/i18n.js LANGS lists them)
const WORDS = {
  en,
  'zh-Hant': () => import('./lang/zh-Hant.json'),
  ja: () => import('./lang/ja.json'),
  ko: () => import('./lang/ko.json'),
  'es-419': () => import('./lang/es-419.json'),
  'pt-BR': () => import('./lang/pt-BR.json'),
  fr: () => import('./lang/fr.json'),
  de: () => import('./lang/de.json'),
  it: () => import('./lang/it.json'),
  pl: () => import('./lang/pl.json'),
  ru: () => import('./lang/ru.json'),
  uk: () => import('./lang/uk.json'),
  tr: () => import('./lang/tr.json'),
  id: () => import('./lang/id.json'),
  vi: () => import('./lang/vi.json'),
};
const FORMATS = {
  wav: { ext: '.wav', label: 'WAV' },
  flac: { ext: '.flac', label: 'FLAC' },
  mp3: { ext: '.mp3', label: 'MP3' },
};
const MOVE = { duration: 240, easing: EASE };
const ease = (t) => 1 - Math.pow(1 - t, 3),
  clamp = (v, a, b) => Math.max(a, Math.min(b, v)),
  lerp = (a, b, t) => a + (b - a) * t;
const clockText = (s, tenths = true) => {
  s += 1e-6;
  const m = Math.floor(s / 60),
    r = s - m * 60;
  return `${String(m).padStart(2, '0')}:${String(Math.floor(r)).padStart(2, '0')}${tenths ? '.' + Math.floor((r % 1) * 10) : ''}`;
};
const COMPUTER = 'pc',
  MIC = 'mic';
const STEP = 1 / 14; // seconds in one bar of a take's line, as the program makes it

// ---------- what's on screen ----------
let phase = 'idle'; // idle, rec, paused, review
// a button's sound never lands in a recording
family.quiet = () => phase === 'rec';
// the take being recorded or listened to: { path, name, rate, frames, all, pc, mic, two, marks, sources, isTake, gen, live }.
// all, pc and mic are its line and the lines of its two parts: left and right of every bar, 0 to 1
let take = null;
const seconds = () => (take ? take.frames / take.rate : 0);
let fmtKey = 'wav',
  toneKey = 'hi';

const shell = createShell({
  name: 'DotAny Recorder',
  icons: LUCIDE,
  words: WORDS,
  notices: () => import('./notices.generated.js'),
  fileKind: '音频',
  licences: [
    ['LAME', '音频编码', 'LGPL-2.0-or-later'],
    ['libFLAC', '音频编码', 'BSD-3-Clause'],
  ],
  formats: FORMATS,
  formatOf: () => fmtKey,
  open: own.openFile,
  show,
  clear,
  // Rename…: not the take being recorded (it is still being written)
  canRename: (doc) => !doc.live,
  renamed: ({ path }) => {
    if (take) take.path = path;
    refreshTakes();
  },
  // what's recorded is already kept; Save As is for putting a copy somewhere, so nothing here is ever unsaved
  dirty: () => false,
  estimate(fmt) {
    if (!take) return null;
    const ch = take.channels;
    return fmt === 'wav'
      ? take.frames * 2 * ch + 44
      : fmt === 'flac'
        ? take.frames * ch * 1.1
        : seconds() * { std: 128, hi: 192, top: 320 }[toneKey] * 125 + 418;
  },
  saveRows(box, fmt, estimate) {
    fmtKey = fmt;
    if (fmt !== 'mp3') return;
    const w = el('div');
    w.append(
      el('span', 'side-label dyn', T('录音品质')),
      chips({
        id: 'toneChips',
        options: [
          ['std', '标准'],
          ['hi', '高'],
          ['top', '极高'],
        ],
        get: () => toneKey,
        pick: (v) => {
          toneKey = v;
          estimate();
        },
      })
    );
    box.appendChild(w);
  },
  save: (path, fmt) => own.saveFile(path, fmt, toneKey),
  saved: () => {},
  keys,
  // with nothing open the recorder is still the recorder: its work stays, and the family's empty page doesn't come
  alwaysWork: true,
});
const say = (t) => shell.say(t),
  sound = shell.sound;

// ---------- the parts ----------
const stage = shell.stage,
  clockBox = el('div', 'clock-box'),
  clockEl = el('div', 'clock', '00:00.0'),
  lengthEl = el('div', 'length'),
  band = el('div', 'band'),
  canvas = document.createElement('canvas'),
  srcBox = el('div', 'srcs'),
  markBox = el('div', 'marks');
canvas.id = 'wave';
srcBox.setAttribute('role', 'group');
band.append(canvas, markBox, srcBox);
// Before a recording there is no time to show: words stand where the figures will, and come up a letter after another
const waitEl = el('div', 'clock wait'),
  clockSpot = el('div', 'clock-spot');
clockSpot.append(waitEl, clockEl);
clockBox.append(clockSpot, lengthEl);
function paintClock() {
  const idle = phase === 'idle',
    t = lit().length ? T('等待开始') : T('未选择声源');
  if (idle && waitEl.getAttribute('aria-label') !== t) {
    const had = waitEl.childElementCount && clockSpot.classList.contains('waiting');
    waitEl.setAttribute('aria-label', t);
    waitEl.textContent = '';
    [...t].forEach((x, i) => {
      const s = el('span', '', x);
      s.style.setProperty('--i', i);
      s.setAttribute('aria-hidden', 'true');
      waitEl.appendChild(s);
    });
    if (had && !reduce) waitEl.animate([{ opacity: 0 }, { opacity: 1 }], MOVE);
    else void waitEl.offsetWidth;
  }
  clockSpot.classList.toggle('waiting', idle);
  clockSpot.classList.toggle('timed', !idle);
  lengthEl.classList.toggle('off', phase !== 'review');
  waitEl.setAttribute('aria-hidden', String(!idle));
  clockEl.setAttribute('aria-hidden', String(idle));
}
stage.append(clockBox, band);
stage.tabIndex = -1;
const dot = shell.head.querySelector('.dot');
const keepFocus = (b) => b.addEventListener('mousedown', (e) => e.preventDefault());
const barBtn = (id, run) => {
  const b = el('button', 'tb');
  b.type = 'button';
  b.id = id;
  keepFocus(b);
  b.addEventListener('click', () => {
    sound();
    run();
  });
  return b;
};
const setBar = (b, ic, tip, off) => {
  b.innerHTML = icon(ic);
  b.setAttribute('aria-label', T(tip));
  b.dataset.tip = T(tip);
  b.disabled = !!off;
};
const pauseBtn = barBtn('pauseBtn', () => pauseResume()),
  backBtn = barBtn('backBtn', () => jump(-10)),
  playBtn = barBtn('playBtn', () => togglePlay()),
  onBtn = barBtn('onBtn', () => jump(10)),
  flagBtn = barBtn('flagBtn', () => mark()),
  rateSep = el('i', 'sep'),
  rateBtn = el('button', 'tb rate');
rateBtn.type = 'button';
rateBtn.id = 'rate';
keepFocus(rateBtn);
const big = el('button', 'big');
big.type = 'button';
big.id = 'recBtn';
big.innerHTML = '<i class="mark"></i>';
keepFocus(big);
big.addEventListener('click', () => {
  sound();
  bigAction();
});
const mid = el('div', 'dock-mid'),
  pill = el('div', 'pill rec-dock'),
  dockRow = el('div', 'dock-row');
const DOCK = [pauseBtn, big, backBtn, playBtn, onBtn, rateSep, flagBtn, rateBtn];
mid.append(...DOCK);
pill.appendChild(mid);
dockRow.appendChild(pill);
const side = el('aside', 'side right on');
side.id = 'takesPanel';
shell.place(side, dockRow);
// at phone width there's no room for the list to stay, so it comes when asked
const listBtn = shell.headButton('listBtn', 'list', '录音列表');
listBtn.setAttribute('aria-pressed', 'false');
function closeList() {
  if (!root.classList.contains('panel-open')) return false;
  root.classList.remove('panel-open');
  listBtn.setAttribute('aria-pressed', 'false');
  return true;
}
listBtn.addEventListener('click', () => {
  sound();
  if (closeList()) return;
  shell.closeAll();
  root.classList.add('panel-open');
  listBtn.setAttribute('aria-pressed', 'true');
});

// ---------- New Recording ----------
// It always starts from nothing: whatever was lit before goes out and only the microphone is on
const fresh = el('button', 'btn soft fresh-btn');
fresh.type = 'button';
fresh.id = 'freshBtn';
keepFocus(fresh);
fresh.addEventListener('click', () => {
  if (busy()) return;
  sound();
  newRecording();
});
const busy = () => phase === 'rec' || phase === 'paused';
function newRecording() {
  closeList();
  if (phase === 'review') {
    shell.goEmpty();
    return;
  }
  srcs.forEach((s) => light(s, s.id === MIC));
  paintSrcs();
  paintDock();
}

// ---------- things that ease: one clock for all of them, so that a line never leaves its row ----------
const moves = new Map();
function to(o, k, v, ms = 420, wait = 0) {
  const key = o._id + k,
    was = moves.get(key);
  if (was ? was.v === v : o[k] === v) return;
  if (reduce) {
    moves.delete(key);
    o[k] = v;
    wake();
    return;
  }
  moves.set(key, { o, k, from: o[k], v, ms, at: performance.now() + wait });
  wake();
}
function put(o, k, v) {
  moves.delete(o._id + k);
  o[k] = v;
}
function step(now) {
  for (const [key, m] of moves) {
    if (now < m.at) continue;
    const t = clamp((now - m.at) / m.ms, 0, 1);
    m.o[m.k] = t === 1 ? m.v : lerp(m.from, m.v, ease(t));
    if (t === 1) moves.delete(key);
  }
}

// ---------- where sound comes from ----------
// what is known of every program met so far, running or only in a take: id -> { name, icon }
const known = new Map();
const nameOf = (id, said) =>
  id === COMPUTER ? T('整台电脑') : id === MIC ? T('麦克风') : (known.get(id) || {}).name || said || id;
function faceOf(id) {
  if (id === COMPUTER || id === MIC) return icon(id === MIC ? 'mic' : 'computer');
  const k = known.get(id);
  if (!k || !k.icon) return icon('program');
  const i = new Image();
  i.src = k.icon;
  i.alt = '';
  i.draggable = false;
  return i.outerHTML;
}
let srcs = [];
function source(id) {
  const on = id === MIC;
  // y: where its row is; reach: how far its line comes out; gain: how much of it is let in; live: whether it makes a sound;
  // stub: the pointer is on it; out: it has come out
  const s = { _id: id, id, on, y: 0, reach: 0, out: 1, gain: 0, live: 0, stub: 0, loud: false, since: 0, last: -1e9 };
  Object.assign(s, { pluck: 0, shown: true, placed: false, b: el('button', 'src') });
  s.reach = s.gain = on ? 1 : 0;
  s.b.type = 'button';
  s.b.dataset.id = id;
  s.b.append(el('span', 'app'), el('span'));
  keepFocus(s.b);
  s.b.addEventListener('click', () => {
    sound();
    pick(s);
  });
  s.b.addEventListener('pointerenter', () => to(s, 'stub', 1, 240));
  s.b.addEventListener('pointerleave', () => to(s, 'stub', 0, 240));
  srcBox.appendChild(s.b);
  nameSrc(s);
  return s;
}
function nameSrc(s) {
  const [face, words] = s.b.children;
  face.innerHTML = faceOf(s.id);
  words.textContent = nameOf(s.id);
  s.b.title = words.textContent;
}
const isProgram = (s) => s.id !== COMPUTER && s.id !== MIC;
const src = (id) => srcs.find((s) => s.id === id);
let over = false;
srcBox.addEventListener('pointerover', () => (over = true));
srcBox.addEventListener('pointerout', (e) => {
  if (!srcBox.contains(e.relatedTarget)) over = false;
});
function light(s, v) {
  if (s.on === v) return;
  s.on = v;
  s.pluck = v ? performance.now() : 0;
  to(s, 'reach', v ? 1 : 0);
  to(s, 'gain', v ? 1 : 0);
}
// the whole computer already has every program in it: one or the other
function pick(s) {
  const v = !s.on;
  if (v && s.id === COMPUTER) srcs.filter(isProgram).forEach((x) => light(x, false));
  if (v && isProgram(s)) srcs.filter((x) => x.id === COMPUTER).forEach((x) => light(x, false));
  light(s, v);
  paintSrcs();
  paintDock();
  if (busy()) own.lightSources(litNow());
}
// as they stand on screen: the programs, the computer, the microphone
const lit = () => srcs.filter((s) => s.on).sort((a, b) => isProgram(b) - isProgram(a));
const litNow = () => lit().map((s) => ({ id: s.id, name: isProgram(s) ? nameOf(s.id) : '' }));
function paintSrcs() {
  srcs.forEach((s) => {
    s.b.setAttribute('aria-pressed', String(s.on));
    s.b.classList.toggle('quiet', isProgram(s) && !s.loud);
  });
  paintClock();
  syncWatch();
}
// programs making a sound come first. A sound has to last before its row moves up (a message's chime doesn't move
// anything), and a row goes back down eight seconds after the last sound; nothing moves under the pointer
let order = [],
  unsorted = false,
  settled = 0;
function sortSrcs(now) {
  let changed = false;
  const settling = now < settled;
  srcs.filter(isProgram).forEach((s) => {
    if (level(s.id) > 0.004) {
      if (now - s.last > 700) s.since = now;
      s.last = now;
    }
    const lasts = settling ? 150 : 1800,
      loud = s.loud ? now - s.last < 8000 : now - s.last < 500 && now - s.since > lasts;
    to(s, 'live', now - s.last < 900 ? 1 : 0);
    if (loud !== s.loud) {
      s.loud = loud;
      changed = true;
    }
  });
  if (changed) {
    srcs.forEach((s) => s.b.classList.toggle('quiet', isProgram(s) && !s.loud));
    unsorted = true;
  }
  if (unsorted && (!over || settling)) {
    unsorted = false;
    order = [...order.filter((id) => src(id).loud), ...order.filter((id) => !src(id).loud)];
    placeSrcs();
  }
}
function placeSrcs(now) {
  const rowH = 46,
    fixed = srcs.filter((s) => !isProgram(s)).map((s) => s.id),
    gap = order.length ? 14 : 0,
    room = Math.max(1, Math.floor((H - 14) / rowH) - fixed.length);
  // a low window shows as many programs as fit: those heard or lit first
  const shown = order.filter((id, i) => i < room || src(id).on),
    over = shown.length - room;
  for (let i = shown.length - 1, left = over; i >= 0 && left > 0; i--)
    if (!src(shown[i]).on) (shown.splice(i, 1), left--);
  const rows = [...shown, ...fixed],
    top = H / 2 - (rows.length * rowH + gap) / 2 + rowH / 2;
  srcs.forEach((s) => {
    const k = rows.indexOf(s.id),
      came = !s.shown || !s.placed;
    s.shown = k >= 0;
    s.b.style.visibility = s.shown ? '' : 'hidden';
    if (!s.shown) return;
    const y = top + k * rowH + (k >= shown.length ? gap : 0);
    if (now || came) put(s, 'y', y);
    else to(s, 'y', y);
    if (came && s.placed && !reduce) s.b.animate([{ opacity: 0 }, { opacity: 1 }], MOVE);
    s.placed = true;
  });
}
// what the system says is running: a program that has opened a sound comes in, one that closed goes, unless it is lit in a
// recording, which takes it in again when it is back
function programsAre(list) {
  const first = !order.length;
  list.forEach((p) => known.set(p.id, p));
  for (const s of srcs.filter(isProgram)) {
    if (list.some((p) => p.id === s.id) || (s.on && busy())) continue;
    s.b.remove();
    srcs = srcs.filter((x) => x !== s);
    order = order.filter((id) => id !== s.id);
    forget(s.id);
    for (const k of ['y', 'reach', 'gain', 'live', 'stub', 'out']) moves.delete(s.id + k);
  }
  for (const p of list) {
    if (src(p.id)) continue;
    const s = source(p.id);
    srcs.push(s);
    order.push(p.id);
    if (!reduce && phase !== 'review') s.b.animate([{ opacity: 0 }, { opacity: 1 }], MOVE);
  }
  if (first) settled = performance.now() + 1200;
  unsorted = true;
  placeSrcs(first);
  paintSrcs();
  paintDock();
  wake();
}
// what the program hears while the page asks it to look
let running = [];
function heardOf(n) {
  if (n.programs) {
    running = n.programs.map((p) => p.id);
    programsAre(n.programs);
  }
  if (!n.levels.length) return;
  const count = n.levels[0].length / 2;
  [COMPUTER, MIC, ...running].forEach((id, k) => {
    // while recording, the microphone is heard through the recording
    if (id === MIC && busy()) return;
    const l = n.levels[k];
    if (l) hear(id, count, (i, side) => l[i * 2 + side] / 1000);
  });
}
// it looks only while the sources are on screen, and opens the microphone only while it is lit and waiting
let watching = null;
function syncWatch(again) {
  const on = document.visibilityState === 'visible' && phase !== 'review',
    hears = on && phase === 'idle' && !!src(MIC) && src(MIC).on,
    want = JSON.stringify([on, hears, chosenMic()]);
  if (want === watching && !again) return;
  watching = want;
  own.setWatch(on, hears, chosenMic());
}
document.addEventListener('visibilitychange', () => {
  syncWatch();
  wake();
});

// ---------- the microphone, chosen in the settings ----------
const MIC_KEY = 'recorder-mic';
const micChoices = [['', '系统默认麦克风']];
const chosenMic = () => store.get(MIC_KEY) || null;
async function refreshMics() {
  const list = await own.listMics().catch(() => []);
  micChoices.splice(1, Infinity, ...list.map((m) => [m.id, m.name]));
}
shell.settingRow('general', {
  id: 'micRow',
  title: '输入设备',
  choices: micChoices,
  // a microphone that isn't there now is kept, and the system's default one is used meanwhile
  get: () => (micChoices.some((c) => c[0] === chosenMic()) ? chosenMic() : ''),
  set: (v) => {
    store.set(MIC_KEY, v || null);
    syncWatch();
  },
});
navigator.mediaDevices?.addEventListener('devicechange', refreshMics);

// ---------- drawing ----------
const BAR = 4,
  MARGIN = 48,
  PACE = 150, // the sources' bars travel 150 pixels a second, each with the height it set out with
  SLICE = BAR / PACE;
const cx = canvas.getContext('2d');
let W = 0,
  H = 0,
  DPR = 1,
  colors = {},
  raf = 0,
  areaW = 1,
  nowX = 1,
  srcX = 1,
  maxH = 1,
  slots = 1,
  playhead = 0;
// what eases of the picture as a whole: review, from the sources to a take; split, one line into two; now, the orange line;
// ghost, what passes the middle unrecorded; slack, paused; fold, the last take lying down; pcA and micA, a part being
// heard; swap, one take turning into the next
const v = { _id: 'v', review: 0, split: 0, now: 0, ghost: 1, slack: 0, fold: 1, pcA: 1, micA: 1, swap: 1 };
let spreading = false; // the take just recorded is spreading out into its whole length
function syncColors() {
  const s = getComputedStyle(root),
    probe = document.createElement('i');
  probe.style.color = 'var(--glass-edge)';
  document.body.appendChild(probe);
  colors = {
    text: s.getPropertyValue('--text').trim(),
    now: s.getPropertyValue('--accent').trim(),
    edge: getComputedStyle(probe).color,
  };
  probe.remove();
}
function size() {
  const r = band.getBoundingClientRect();
  DPR = devicePixelRatio || 1;
  W = Math.max(1, r.width);
  H = Math.max(1, r.height);
  canvas.width = Math.round(W * DPR);
  canvas.height = Math.round(H * DPR);
  areaW = Math.max(1, W - (parseFloat(getComputedStyle(root).getPropertyValue('--rail')) || 0));
  const tight = areaW < 560,
    sw = tight ? 164 : 172;
  srcBox.style.setProperty('--src-w', sw + 'px');
  srcX = areaW - 8 - sw;
  nowX = Math.round(tight ? areaW * 0.3 : areaW < 700 ? areaW * 0.4 : areaW / 2);
  maxH = Math.min(H - 56, 236);
  slots = Math.max(8, Math.floor((areaW - MARGIN * 2) / BAR));
  if (take && !take.live) fit(take);
  before = gone = null;
  placeSrcs(true);
}
const slotX = (p) => MARGIN + p * (slots - 1) * BAR; // a place in the take, 0 to 1
/** One bar: its upper half the left side, its lower half the right. */
function stick(x, y, l, r, a) {
  if (a < 0.01) return;
  cx.globalAlpha = a;
  const up = Math.max(1, l);
  cx.fillRect(x, y - up, 2, up + Math.max(1, r));
}
const amp = (p) => Math.pow(Math.min(1, p * 1.1), 0.8); // loud and quiet nearer to each other than they are
// each source's line, from its row to the orange line
function lines(w, now) {
  const L = srcX - 10 - nowX,
    m = H / 2;
  if (L < 20 || v.review > 0.99) return;
  for (const lights of [false, true])
    for (const s of srcs) {
      if (s.on !== lights || !s.shown) continue;
      const seen = isProgram(s) ? Math.max(s.live, s.stub) : 1;
      if (s.reach === 0 && seen < 0.01) continue;
      const far = lerp(0.3 + 0.1 * s.stub, 1, s.reach) * (1 - v.slack * 0.1 * s.reach),
        wob = s.pluck ? (now - s.pluck) / 840 : 1;
      for (let k0 = Math.floor(w / SLICE), i = k0; ; i--) {
        const x = srcX - 10 - (reduce ? (k0 - i) * BAR : (w - i * SLICE) * PACE);
        if (x <= nowX + 3) break;
        const u = (x - nowX) / L; // 0 at the orange line, 1 at the row
        if (1 - u > far) break;
        // going to a take, the lines are drawn into the middle
        if (u > 1 - v.review) continue;
        const k = clamp((u - 0.03) / 0.8, 0, 1),
          near = k * k * k * (k * (k * 6 - 15) + 10),
          at = reduce ? w : i * SLICE,
          l = swell(s.id, 0, at),
          r = swell(s.id, 1, at),
          tall = lerp(maxH * 0.86, 26, Math.pow(near, 0.6)) / 2;
        let y = lerp(m, s.y, near);
        // lit, it swings like a string just plucked
        if (wob < 1 && !reduce)
          y += Math.sin(Math.PI * clamp(1 - (1 - u) / far, 0, 1)) * Math.sin(wob * Math.PI * 3) * 6 * (1 - wob) ** 2;
        const loud = Math.min(1, Math.max(l, r) * 9),
          end = clamp((far - (1 - u)) / lerp(0.3, 0.04, s.reach), 0, 1),
          a = lerp(0.34 * seen, lerp(0.34, 1, loud), s.reach) * (s.reach > 0.98 && !v.slack ? 1 : end);
        stick(x, y, amp(l) * tall, amp(r) * tall, a * s.out);
      }
    }
}
// before recording, what the lit sources add up to passes the middle and is gone: nothing is kept yet
function passing(w) {
  const much = v.ghost * 0.6 * Math.max(0, ...srcs.map((s) => s.gain));
  if (much < 0.01) return;
  const m = H / 2,
    half = (maxH / 2) * 0.86,
    far = Math.min(nowX - 8, 240),
    start = srcX - 10,
    k0 = Math.floor(w / SLICE),
    sum = (side, at) => Math.min(1, Math.hypot(...srcs.map((s) => (s.gain ? swell(s.id, side, at) * s.gain : 0))));
  for (let i = reduce ? k0 : Math.floor((w - (start - nowX) / PACE) / SLICE); ; i--) {
    const x = reduce ? nowX - (k0 - i) * BAR : start - (w - i * SLICE) * PACE,
      f = 1 - (nowX - x) / far,
      at = reduce ? w : i * SLICE;
    if (f <= 0) break;
    stick(x, m, amp(sum(0, at)) * half, amp(sum(1, at)) * half, much * f * f);
  }
}
// the take as it is recorded; `fitted`, its bars move from where they were to where they'll stand
function takeLive(at, a, fitted) {
  const bars = take.lived || take.all,
    n = bars.length,
    half = maxH / 2;
  for (let i = n - 1; i >= 0; i--) {
    const lx = nowX - (at / STEP - i) * BAR,
      x = fitted ? lerp(lx, slotX(n > 1 ? i / (n - 1) : 0), fitted) : lx;
    if (x < -4) {
      if (!fitted) break;
      continue;
    }
    const grow = phase === 'rec' && !reduce ? ease(clamp((at - (i + 1) * STEP) / 0.2, 0, 1)) : 1;
    stick(x, H / 2, amp(bars[i][0]) * half * grow, amp(bars[i][1]) * half * grow, a);
  }
}
/** The take drawn to the width: for each side and each slot, the tallest of the bars that fall in it. */
function fit(t) {
  const run = (bars) => {
    const n = bars.length;
    return [0, 1].map((side) =>
      Float32Array.from({ length: slots }, (_, k) => {
        if (!n) return 0;
        const a = (k * (n - 1)) / (slots - 1),
          i = Math.min(n - 1, Math.floor(a));
        if (n < slots) return lerp(bars[i][side], bars[Math.min(n - 1, i + 1)][side], a - i);
        let most = bars[i][side];
        for (let j = i + 1; j < Math.floor(((k + 1) * (n - 1)) / (slots - 1)) && j < n; j++)
          most = Math.max(most, bars[j][side]);
        return most;
      })
    );
  };
  t.fit = { all: run(t.all), two: t.two };
  if (t.two) Object.assign(t.fit, { pc: run(t.pc), mic: run(t.mic) });
}
let before = null; // the take shown last, while its bars turn into this one's
const laneGap = () => Math.min(H * 0.25, 136),
  laneHalf = () => Math.min((H - 130) / 4, 88),
  partY = (part) => H / 2 + (part === 'pc' ? -1 : 1) * laneGap();
function takeFit(a) {
  const f = take.fit,
    old = before && v.swap < 1 ? before : null;
  // one line parts into two: the computer above, the microphone below
  for (const part of v.split < 0.01 ? ['pc'] : ['pc', 'mic']) {
    const y = lerp(H / 2, partY(part), v.split),
      half = lerp(maxH / 2, laneHalf(), v.split),
      own = f.two ? f[part] : f.all,
      was = old && (old.two ? old[part] : old.all),
      heard = lerp(0.34, 1, part === 'pc' ? v.pcA : v.micA);
    const tall = (side, k) => {
      const mine = f.two ? lerp(f.all[side][k], own[side][k], v.split) : own[side][k];
      return amp(was ? lerp(was[side][k], mine, v.swap) : mine) * half;
    };
    for (let k = 0; k < slots; k++)
      stick(MARGIN + k * BAR, y, tall(0, k), tall(1, k), a * ((k + 0.5) / slots <= playhead ? 1 : 0.34) * heard);
  }
}
// the take lies down where it stands, from its ends to the middle, as the sources come out
let gone = null;
function lieDown() {
  const reach = Math.max(nowX - MARGIN, slotX(1) - nowX);
  for (const part of gone.fit.two ? ['pc', 'mic'] : ['all']) {
    const y = part === 'all' ? H / 2 : partY(part),
      half = part === 'all' ? maxH / 2 : laneHalf(),
      f = gone.fit[part];
    for (let k = 0; k < slots; k++) {
      const x = MARGIN + k * BAR,
        up = 1 - clamp(v.fold * 2 - (1 - Math.abs(x - nowX) / reach), 0, 1),
        a = up * ((k + 0.5) / slots <= gone.at ? 1 : 0.34);
      stick(x, y, amp(f[0][k]) * half * up, amp(f[1][k]) * half * up, a);
    }
  }
}
/** The sources come out one after another, and their lines after them. */
function comeOut() {
  if (reduce) return;
  gone = { fit: take.fit, at: playhead };
  put(v, 'fold', 0);
  to(v, 'fold', 1);
  srcs
    .filter((s) => s.shown)
    .sort((a, b) => a.y - b.y)
    .forEach((s, i) => {
      const wait = 240 + i * 45;
      put(s, 'reach', 0);
      to(s, 'reach', s.on ? 1 : 0, 840, wait + 120);
      put(s, 'out', 0);
      to(s, 'out', 1, 420, wait);
      s.pluck = 0;
      s.b.animate(
        [
          { opacity: 0, translate: '16px 0' },
          { opacity: 1, translate: '0 0' },
        ],
        { duration: 420, delay: wait, easing: EASE, fill: 'backwards' }
      );
    });
}
// while recording, the line moves with the clock, held to what the disk has heard so it never drifts away from it
let heardAt = 0,
  heardWhen = 0,
  shownAt = 0;
const recAt = () => {
  if (phase === 'rec')
    shownAt = Math.max(shownAt, Math.min(heardAt + (performance.now() - heardWhen) / 1000, heardAt + 0.12));
  return shownAt;
};
function draw(now) {
  const w = now / 1000 + 1,
    m = Math.round(H / 2);
  cx.setTransform(DPR, 0, 0, DPR, 0, 0);
  cx.clearRect(0, 0, W, H);
  cx.fillStyle = colors.edge;
  cx.globalAlpha = 1;
  // the line everything sits on; in two when the take is
  if (v.split > 0) for (const d of [-1, 1]) cx.fillRect(0, Math.round(H / 2 + d * laneGap() * v.split), areaW, 1);
  else cx.fillRect(0, m, lerp(nowX, areaW, v.review), 1);
  cx.fillStyle = colors.text;
  lines(w, now);
  passing(w);
  if (gone && v.fold >= 1) gone = null;
  if (gone) lieDown();
  if (take) {
    if (take.live) takeLive(recAt(), 1, 0);
    else if (spreading) {
      const t = clamp((v.review - 0.62) / 0.38, 0, 1);
      if (t < 1) takeLive(shownAt, 1 - t * t, v.review);
      if (t > 0) takeFit(t);
      if (v.review === 1) {
        spreading = false;
        take.lived = null;
      }
    } else takeFit(v.review);
  }
  // now, in the family's orange: it opens from the middle when recording starts
  if (v.now > 0.01) {
    const plain = maxH / 2 + 8,
      x = lerp(nowX, slotX(playhead), v.review),
      h = lerp(plain, lerp(plain, laneGap() + laneHalf() + 8, v.split), v.review) * v.now;
    cx.globalAlpha = 1;
    cx.fillStyle = colors.now;
    cx.fillRect(Math.round(x) - 1, H / 2 - h, 2, h * 2);
  }
  cx.globalAlpha = 1;
  placeMarks();
  placeLanes();
}
let sorted = 0;
function tick(now) {
  raf = 0;
  step(now);
  let again = moves.size > 0 || srcs.some((s) => s.pluck && now - s.pluck < 840);
  if (phase !== 'review') {
    // with nothing lit and nothing to hear, the picture stands still; the program's next word wakes it
    again ||= phase === 'rec' || srcs.some((s) => s.on || s.live > 0 || s.stub > 0);
    if (now - sorted > 100) {
      sorted = now;
      sortSrcs(now);
    }
  }
  srcs.forEach((s) => {
    const y = `translateY(${s.y.toFixed(2)}px)`;
    if (s.t !== y) s.b.style.transform = s.t = y;
  });
  if (phase === 'rec') {
    const at = recAt(),
      c = clockText(at),
      len = side.querySelector('.take.live .take-len'),
      l = clockText(at, false);
    if (clockEl.textContent !== c) clockEl.textContent = c;
    if (len && len.textContent !== l) len.textContent = l;
  }
  if (playing) {
    const s = player().currentTime;
    playhead = clamp(s / Math.max(seconds(), 0.001), 0, 1);
    clockEl.textContent = clockText(s);
    again = true;
  }
  draw(now);
  if (again) wake();
}
function wake() {
  if (!raf) raf = requestAnimationFrame(tick);
}

// ---------- marks ----------
let marks = [];
const canMark = () => busy() || (phase === 'review' && take.isTake);
function drawMarks() {
  markBox.textContent = '';
  marks = [];
  if (!take) return;
  take.marks.forEach((k, i) => {
    const m = el('div', 'mk'),
      t = el('div', 'mk-t'),
      n = el('button', 'mk-n', String(i + 1)),
      words = el('span', 'mk-w' + (k.note ? '' : ' none'), k.note || T('添加备注'));
    n.type = 'button';
    n.setAttribute('aria-label', T('标记 {n}', { n: i + 1 }));
    keepFocus(n);
    n.addEventListener('click', () => {
      if (phase !== 'review') return;
      sound();
      seek(k.at);
    });
    words.title = k.note;
    words.addEventListener('click', () => {
      const f = field(k.note, async (x) => {
        const noted = take,
          now = x !== null && x !== k.note && (await own.noteMark(i, x));
        if (now) {
          noted.marks = now;
          // the list searches notes too: its row has the new words at once
          const r = takes.find((t) => t.path === noted.path);
          if (r) {
            r.marks = now;
            if (finding) paintTakes();
          }
        }
        drawMarks();
      });
      words.replaceWith(f);
      f.start();
    });
    t.append(n, words);
    m.appendChild(t);
    markBox.appendChild(m);
    marks.push({ m, t, k });
    if (take.live && i === take.marks.length - 1) m.classList.add('latest');
  });
  placeMarks();
}
/** The family's underlined field, as wide as its words; done(null) when it is left as it was. */
const measure = document.createElement('canvas').getContext('2d');
function field(value, done) {
  const f = el('label', 'field'),
    w = el('span', 'field-in'),
    i = el('input');
  i.type = 'text';
  i.value = value;
  i.spellcheck = false;
  i.autocomplete = 'off';
  w.appendChild(i);
  f.appendChild(w);
  const wide = () => {
    const c = getComputedStyle(i);
    measure.font = `${c.fontWeight} ${c.fontSize} ${c.fontFamily}`;
    w.style.width = Math.max(60, Math.ceil(measure.measureText(i.value).width) + 4) + 'px';
  };
  let ended = false;
  const end = (keep) => {
    if (ended) return;
    ended = true;
    done(keep ? i.value.trim() : null);
  };
  i.addEventListener('input', wide);
  i.addEventListener('blur', () => end(true));
  i.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter' && !e.isComposing) end(true);
    else if (e.key === 'Escape') end(false);
  });
  for (const e of ['click', 'dblclick', 'pointerdown']) f.addEventListener(e, (x) => x.stopPropagation());
  f.start = () => {
    inkfall(i);
    wide();
    i.focus();
    i.select();
  };
  return f;
}
function placeMarks() {
  if (!take || !marks.length) return;
  const at = shownAt,
    long = Math.max(seconds(), 0.001),
    xs = marks.map(({ k }) => {
      const lx = nowX - ((at - k.at) / STEP) * BAR,
        fx = slotX(Math.min(1, k.at / long));
      return take.live ? lx : spreading ? lerp(lx, fx, v.review) : fx;
    }),
    tall = Math.round(H / 2 + lerp(maxH / 2, laneGap() + laneHalf(), v.split) + 8);
  marks.forEach(({ m, t }, i) => {
    m.style.transform = `translateX(${xs[i].toFixed(1)}px)`;
    m.style.height = tall + 'px';
    m.style.visibility = xs[i] < -200 ? 'hidden' : '';
    const end = i + 1 < xs.length ? xs[i + 1] : take.live ? xs[i] + 400 : areaW - 8;
    t.style.maxWidth = Math.max(20, end - xs[i] - 4) + 'px';
  });
}
async function mark() {
  if (!canMark()) return;
  const was = take,
    at = busy() ? null : playhead * seconds(),
    had = take.marks.map((m) => m.at),
    now = await own.addMark(at);
  if (!now || take !== was) return;
  take.marks = now;
  drawMarks();
  const last = marks.find(({ k }) => !had.includes(k.at));
  if (last) {
    last.m.classList.add('latest');
    if (!reduce)
      last.m.animate([{ clipPath: 'inset(50% -400px 50% 0)' }, { clipPath: 'inset(0 -400px 0 0)' }], {
        duration: 420,
        easing: EASE,
      });
  }
  wake();
}

// ---------- a take's two parts ----------
const muted = { pc: false, mic: false };
const lanes = Object.fromEntries(
  ['pc', 'mic'].map((part) => {
    const b = el('button', 'lane');
    b.type = 'button';
    b.dataset.part = part;
    keepFocus(b);
    b.addEventListener('click', () => {
      sound();
      muted[part] = !muted[part];
      paintLanes();
      choosePlayer();
    });
    band.appendChild(b);
    return [part, b];
  })
);
// what an earlier version recorded doesn't say what of: it was the microphone
const sourcesOf = (t) => (t.sources.length || t.isTake === false ? t.sources : [{ id: MIC, name: '' }]);
const faces = (list) => list.map((s) => faceOf(s.id)).join('');
function paintLanes() {
  const two = phase === 'review' && take && take.two;
  for (const part of ['pc', 'mic']) {
    const b = lanes[part],
      was = b.classList.contains('on');
    if (two) {
      const list = take.sources.filter((s) => (s.id === MIC) === (part === 'mic')),
        icons = el('span', 'faces');
      icons.innerHTML = faces(list);
      b.replaceChildren(icons, el('span', '', list.map((s) => nameOf(s.id, s.name)).join(T('、'))));
    }
    b.setAttribute('aria-pressed', String(!muted[part]));
    b.dataset.tip = T(muted[part] ? '恢复试听' : '试听时静音');
    b.style.transitionDelay = !was && two && spreading ? 'var(--t-3)' : '';
    b.classList.toggle('on', !!two);
    to(v, part + 'A', muted[part] ? 0 : 1, 240);
  }
}
function placeLanes() {
  for (const part of ['pc', 'mic']) {
    const y = Math.round(partY(part) - laneHalf() - 26);
    if (lanes[part].y === y) continue;
    lanes[part].y = y;
    lanes[part].style.transform = `translate(${MARGIN + 12}px, ${y}px)`;
  }
}

// ---------- the one flow ----------
function dockHas(list) {
  const was = pill.offsetWidth,
    came = DOCK.filter((b) => b.hidden && list.includes(b));
  if (DOCK.every((b) => b.hidden === !list.includes(b))) return;
  DOCK.forEach((b) => (b.hidden = !list.includes(b)));
  mid.classList.toggle('lone', list.length === 1);
  if (reduce || !was) return;
  const is = pill.offsetWidth;
  if (was !== is) {
    pill.classList.add('turning');
    pill.animate([{ width: was + 'px' }, { width: is + 'px' }], MOVE).onfinish = () => pill.classList.remove('turning');
  }
  came.forEach((b) => b.animate([{ opacity: 0 }, { opacity: 1 }], MOVE));
}
function paintDock() {
  paintClock();
  const rec = phase === 'rec',
    paused = phase === 'paused',
    review = phase === 'review';
  root.classList.toggle('review', review);
  fresh.disabled = busy();
  dockHas(
    review
      ? [backBtn, playBtn, onBtn, rateSep, ...(take.isTake ? [flagBtn] : []), rateBtn]
      : busy()
        ? [pauseBtn, big, flagBtn]
        : [big]
  );
  big.classList.toggle('on', rec);
  big.classList.toggle('paused', paused);
  big.disabled = phase === 'idle' && !lit().length;
  big.dataset.tip = T(busy() ? '结束 · R' : '开始录音 · R');
  big.setAttribute('aria-label', big.dataset.tip);
  setBar(pauseBtn, paused ? 'play' : 'pause', paused ? '继续 · 空格' : '暂停 · 空格');
  setBar(backBtn, 'rewind', '后退 10 秒 · ←');
  setBar(playBtn, playing ? 'pause' : 'play', playing ? '暂停 · 空格' : '播放 · 空格');
  setBar(onBtn, 'forward', '前进 10 秒 · →');
  setBar(flagBtn, 'flag', '标记节点 · M');
  rateBtn.textContent = rateWord();
  rateBtn.setAttribute('aria-label', T('播放速度'));
  // the family's dot: orange while recording, which is what's happening now; dark while paused
  dot.className = rec ? 'dot now' : paused ? 'dot edited' : 'dot';
}
function stamp() {
  const d = new Date(),
    p = (n) => String(n).padStart(2, '0');
  return T('录音 {time}', {
    time: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}`,
  });
}
let starting = false;
async function startRecording() {
  if (starting || busy()) return;
  if (!lit().length) {
    say(T('未选择声源'));
    return;
  }
  starting = true;
  shell.closeAll();
  closeList();
  const r = await own
    .startRecording(stamp(), litNow(), chosenMic(), heard)
    .catch((e) => ({ status: 'failed', detail: String(e) }));
  starting = false;
  if (r.status !== 'ok') {
    sound();
    const why = {
      nomic: '未检测到可用的麦克风设备。',
      // the Mac only: the person said no to the microphone, now or earlier
      denied: '麦克风权限未开启，请在「系统设置 › 隐私与安全性 › 麦克风」中允许 DotAny Recorder。',
    };
    say(T(why[r.status] || '无法启动录音。'));
    syncWatch(true);
    return;
  }
  take = { path: r.path, name: r.title, rate: r.rate, frames: 0, channels: 2, created: r.created };
  Object.assign(take, { all: [], marks: [], sources: litNow(), isTake: true, live: true, two: false });
  phase = 'rec';
  heardAt = shownAt = playhead = 0;
  heardWhen = performance.now();
  clockEl.textContent = clockText(0);
  // the take being made is the open file: the top bar names it
  await shell.openPath(r.path);
  to(v, 'now', 1);
  to(v, 'ghost', 0, 240);
  to(v, 'review', 0);
  drawMarks();
  paintDock();
  paintSrcs();
  shell.setState('录音中');
  refreshTakes();
  wake();
}
// what the writing thread says, some thirty times a second
function heard(m) {
  if (!take || !take.live) return;
  // the computer and the microphone together, for the one line there is while recording
  for (const [l, r, mic] of m.bars) take.all.push([l, r].map((x) => Math.min(1, Math.hypot(x, mic))));
  take.frames = m.frames;
  heardAt = m.frames / take.rate;
  heardWhen = performance.now();
  if (m.mic.length) hear(MIC, m.mic.length, (i) => m.mic[i]);
  if (m.failed) say(T('无法写入磁盘，已录制部分已保存。'));
  else if (m.lost && m.over) say(T('麦克风连接已断开，此前录制的音频已自动保存。'));
  else if (m.lost) {
    // the others go on without it
    light(src(MIC), false);
    paintSrcs();
    own.lightSources(litNow());
    say(T('麦克风连接已断开，其余声源继续录制。'));
  }
  if (m.over) stopRecording();
}
// presses in quick succession each count, one after another
let pauses = Promise.resolve();
function pauseResume() {
  pauses = pauses.then(pauseOrResume, pauseOrResume);
  return pauses;
}
async function pauseOrResume() {
  if (phase === 'rec') {
    phase = 'paused';
    await own.pauseRecording(true);
    to(v, 'slack', 1);
    shell.setState('已暂停');
  } else if (phase === 'paused') {
    await own.pauseRecording(false);
    phase = 'rec';
    heardWhen = performance.now();
    to(v, 'slack', 0);
    shell.setState('录音中');
  } else return;
  paintDock();
  wake();
}
let stopping = false;
async function stopRecording() {
  if (stopping || !busy()) return;
  stopping = true;
  recAt();
  phase = 'paused';
  const path = await own.stopRecording();
  stopping = false;
  if (!path) return;
  // the line spreads out into the whole take
  spreading = true;
  await shell.openPath(path);
}
function bigAction() {
  if (busy()) stopRecording();
  else if (phase === 'review') newRecording();
  else startRecording();
}
const wholes = (bars) => bars.map((b) => b.map((x) => x / 1000));

// the shell opened a file: the take being made, or one to listen to
function show(r) {
  if (r.live) return;
  closeRate();
  stopPlay();
  const was = phase === 'review' && take ? take.fit : null,
    lived = spreading && take && take.path === r.path ? take.all : null;
  spreading = !!lived && !reduce;
  take = { path: r.path, name: r.title, rate: r.rate, frames: r.frames, channels: r.channels, created: r.created };
  Object.assign(take, { all: wholes(r.bars), marks: r.marks, sources: r.sources, isTake: r.take, gen: r.gen, lived });
  take.two = !!r.parts;
  if (r.parts) [take.pc, take.mic] = r.parts.map(wholes);
  fit(take);
  before = was;
  put(v, 'swap', was ? 0 : 1);
  to(v, 'swap', 1);
  phase = 'review';
  playhead = 0;
  muted.pc = muted.mic = false;
  put(v, 'pcA', 1);
  put(v, 'micA', 1);
  to(v, 'review', 1);
  to(v, 'now', 1);
  to(v, 'ghost', 0, 240);
  to(v, 'slack', 0);
  to(v, 'split', take.two ? 1 : 0, 420, spreading ? 300 : 0);
  loadPlayers();
  clockEl.textContent = clockText(0);
  lengthEl.textContent = clockText(seconds());
  drawMarks();
  paintDock();
  paintLanes();
  shell.setState('');
  refreshTakes();
  learn(take.sources).then(paintLanes);
  syncWatch();
  wake();
}
// back to the sources: the take goes, and they come out of their rows again
function clear() {
  closeRate();
  if (busy()) own.stopRecording().then(refreshTakes);
  const was = phase === 'review' && take;
  stopPlay();
  phase = 'idle';
  before = null;
  spreading = false;
  put(v, 'split', 0);
  put(v, 'now', 0);
  put(v, 'review', 0);
  put(v, 'slack', 0);
  srcs.forEach((s) => {
    s.on = s.id === MIC;
    s.pluck = 0;
    for (const k of ['reach', 'gain']) put(s, k, s.on ? 1 : 0);
  });
  placeSrcs(true);
  if (was) {
    comeOut();
    put(v, 'ghost', 0);
    to(v, 'ghost', 1, 840, 700);
  } else to(v, 'ghost', 1);
  take = null;
  playhead = 0;
  drawMarks();
  unloadPlayers();
  paintLanes();
  paintDock();
  paintSrcs();
  refreshTakes();
  wake();
}

// ---------- listening ----------
// The whole take, and each of its parts by itself, each in a player of its own: muting one part goes on in the other's.
// 'metadata', not 'auto': the length and the first bytes are read when a take opens, but WebView2 starts its playing
// machinery only when it plays. Started up front it would hold memory in the GPU process for as long as the window
// lives, even for a take nobody listens to
const players = Object.fromEntries(
  ['all', 'pc', 'mic'].map((part) => {
    const p = new Audio();
    p.preload = 'metadata';
    p.addEventListener('ended', () => p === player() && stopPlay(true));
    return [part, p];
  })
);
let playing = false,
  rate = 1,
  part = 'all';
const player = () => players[part];
function loadPlayers() {
  part = 'all';
  const from = (p, path) => {
    p.src = convertFileSrc(take.gen + path, 'take');
    p.playbackRate = p.defaultPlaybackRate = rate;
    p.muted = false;
  };
  unloadPlayers();
  from(players.all, '');
  if (!take.two) return;
  from(players.pc, '/computer');
  from(players.mic, '/mic');
}
function unloadPlayers() {
  Object.values(players).forEach((p) => p.removeAttribute('src'));
}
function choosePlayer() {
  const was = player(),
    at = playing ? was.currentTime : playhead * seconds();
  part = muted.pc === muted.mic ? 'all' : muted.pc ? 'mic' : 'pc';
  players.all.muted = muted.pc && muted.mic;
  if (player() === was) return;
  player().currentTime = at;
  if (!playing) return;
  player()
    .play()
    .catch(() => stopPlay());
  was.pause();
}
async function togglePlay() {
  if (playing) return stopPlay();
  if (phase !== 'review' || !take) return;
  if (playhead >= 0.999) playhead = 0;
  player().currentTime = playhead * seconds();
  try {
    await player().play();
  } catch {
    return;
  }
  playing = true;
  paintDock();
  wake();
}
function stopPlay(ended) {
  if (!playing) return;
  playing = false;
  player().pause();
  if (ended) {
    playhead = 1;
    clockEl.textContent = clockText(seconds());
  }
  if (phase === 'review') paintDock();
  wake();
}
function seek(s) {
  s = clamp(s, 0, seconds());
  playhead = s / Math.max(seconds(), 0.001);
  player().currentTime = s;
  clockEl.textContent = clockText(s);
  wake();
}
const jump = (d) => phase === 'review' && seek(playhead * seconds() + d);
const timeAt = (e) =>
  seconds() * clamp((e.clientX - canvas.getBoundingClientRect().left - MARGIN) / ((slots - 1) * BAR), 0, 1);
canvas.addEventListener('pointerdown', (e) => {
  if (phase !== 'review' || e.button || e.clientX > areaW) return;
  seek(timeAt(e));
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener('pointermove', (e) => {
  if (phase === 'review' && canvas.hasPointerCapture(e.pointerId)) seek(timeAt(e));
});
// the speed: Video's button and its sheet
const rateWord = () => (rate === 1 ? T('倍速') : T('{rate} 倍', { rate }));
const rateSheet = el('div', 'seg rate-sheet'),
  ratePl = el('i', 'pl');
rateSheet.id = 'rateSheet';
rateSheet.appendChild(ratePl);
document.body.appendChild(rateSheet);
const rateBtns = [0.5, 1, 1.25, 1.5, 2].map((x) => {
  const b = el('button', 'sg', String(x));
  b.type = 'button';
  b.dataset.v = x;
  keepFocus(b);
  b.addEventListener('click', () => {
    sound();
    rate = x;
    Object.values(players).forEach((p) => (p.playbackRate = p.defaultPlaybackRate = x));
    rateBtn.textContent = rateWord();
    placeRate();
  });
  rateSheet.appendChild(b);
  return b;
});
function placeRate() {
  const on = rateBtns.find((b) => +b.dataset.v === rate);
  rateBtns.forEach((b) => b.setAttribute('aria-pressed', String(b === on)));
  ratePl.style.transform = `translateX(${on.offsetLeft}px)`;
  ratePl.style.width = on.offsetWidth + 'px';
}
function closeRate() {
  if (!rateSheet.classList.contains('on')) return false;
  rateSheet.classList.remove('on');
  rateBtn.removeAttribute('aria-pressed');
  return true;
}
rateBtn.addEventListener('click', () => {
  sound();
  if (closeRate()) return;
  const r = rateBtn.getBoundingClientRect(),
    w = rateSheet.offsetWidth;
  rateSheet.style.left = clamp(r.left + r.width / 2 - w / 2, 8, innerWidth - w - 8) + 'px';
  rateSheet.style.bottom = innerHeight - dockRow.getBoundingClientRect().top + 8 + 'px';
  placeRate();
  rateBtn.setAttribute('aria-pressed', 'true');
  rateSheet.classList.add('on');
});
document.addEventListener('pointerdown', (e) => {
  if (!rateSheet.contains(e.target) && !rateBtn.contains(e.target)) closeRate();
});

// ---------- recordings: the side panel, a row for each take ----------
let takes = [],
  finding = null; // what is searched for, while the search is open
const currentRow = () => take && takes.find((t) => t.path === take.path);
/** Names and icons of the programs in takes, asked for once each. */
async function learn(sources) {
  const ids = [...new Set(sources.map((s) => s.id))].filter((id) => id !== MIC && id !== COMPUTER && !known.has(id));
  if (!ids.length) return;
  for (const p of await own.programs(ids).catch(() => [])) known.set(p.id, p);
}
let listing = 0;
async function refreshTakes() {
  const seq = ++listing,
    r = await own.listTakes();
  await learn(r.rows.flatMap((t) => t.sources));
  if (seq !== listing) return;
  takes = r.rows;
  paintTakes();
}
function whenText(t) {
  if (t.live) return T('正在录音');
  if (t.recovered) return T('异常中断恢复');
  if (t.incomplete) return T('不完整');
  const d = new Date(t.created),
    p = (n) => String(n).padStart(2, '0'),
    hm = `${p(d.getHours())}:${p(d.getMinutes())}`,
    day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime(),
    ago = Math.round((day(new Date()) - day(d)) / 86400000);
  if (ago === 0) return `${T('今天')} ${hm}`;
  if (ago === 1) return `${T('昨天')} ${hm}`;
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${hm}`;
}
const takeHead = el('div', 'take-head'),
  sideBody = el('div', 'side-body'),
  takeList = el('div', 'takes'),
  listPill = el('i', 'list-pl');
takeList.appendChild(listPill);
sideBody.appendChild(takeList);
side.append(takeHead, fresh, sideBody);
// 10px beside the rows, whether the scrollbar takes them or floats over them
new ResizeObserver(() => {
  sideBody.style.paddingRight = Math.max(0, 10 - (sideBody.offsetWidth - sideBody.clientWidth)) + 'px';
}).observe(side);
const headBtn = (ic, tip, run) => {
  const b = el('button', 'find-btn');
  b.type = 'button';
  b.innerHTML = icon(ic);
  b.title = T(tip);
  b.setAttribute('aria-label', b.title);
  keepFocus(b);
  b.addEventListener('click', () => {
    sound();
    run();
  });
  return b;
};
function paintHead() {
  takeHead.textContent = '';
  if (finding !== null) {
    const f = el('label', 'field'),
      w = el('span', 'field-in'),
      i = el('input'),
      end = () => {
        finding = null;
        paintHead();
        paintTakes();
      };
    i.type = 'text';
    i.value = finding;
    i.placeholder = T('搜索录音');
    i.spellcheck = false;
    i.setAttribute('aria-label', i.placeholder);
    w.appendChild(i);
    f.appendChild(w);
    i.addEventListener('input', () => {
      finding = i.value;
      paintTakes();
    });
    i.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') end();
    });
    takeHead.append(f, headBtn('close', '关闭搜索', end));
    inkfall(i);
    i.focus();
  } else {
    const ways = el('div', 'ways'),
      c = headBtn('trash', '清空录音列表', askClear),
      s = headBtn('search', '搜索录音', () => {
        finding = '';
        paintHead();
      });
    c.id = 'clearTakes';
    s.id = 'findTakes';
    ways.append(c, s);
    takeHead.append(el('h3', '', T('录音列表')), ways);
  }
  paintClear();
}
const paintClear = () => {
  const c = document.getElementById('clearTakes');
  if (c) c.classList.toggle('off', !takes.some((t) => !t.live));
};
const fade = (nodes) => !reduce && [...nodes].forEach((x) => x.animate([{ opacity: 0 }, { opacity: 1 }], MOVE));
takeHead.addEventListener('click', (e) => e.target.closest('.find-btn:not(#clearTakes)') && fade(takeHead.children));
function row(t) {
  const b = el('div', 'take' + (t.live ? ' live' : ''));
  b.setAttribute('role', 'button');
  b.tabIndex = 0;
  b.setAttribute('aria-current', String(!!take && t.path === take.path));
  b._take = t;
  const w = el('span', 'take-t'),
    small = el('small');
  small.innerHTML = '<span></span>' + faces(sourcesOf(t));
  small.firstChild.textContent = whenText(t);
  w.append(el('b', '', t.name), small);
  w.firstChild.title = t.name;
  const end = el('span', 'take-end');
  end.appendChild(el('span', 'take-len', clockText(t.frames / t.rate, false)));
  b.append(w, end);
  if (t.live) return b;
  // on hover or focus, the length makes way for what can be done with this take: open it in Audio, delete it
  const act = (ic, tip, run) => {
    const d = el('button', 'take-act');
    d.type = 'button';
    d.innerHTML = icon(ic);
    d.title = T(tip);
    d.setAttribute('aria-label', d.title);
    keepFocus(d);
    d.addEventListener('click', (e) => {
      e.stopPropagation();
      sound();
      run();
    });
    d.addEventListener('dblclick', (e) => e.stopPropagation());
    return d;
  };
  const acts = el('span', 'take-acts');
  acts.append(
    act('audio', '在 Audio 中编辑', () => openInAudio(t)),
    act('trash', '删除此段录音', () => removeTakes([t]))
  );
  end.appendChild(acts);
  const pickIt = () => {
    if ((take && t.path === take.path) || busy()) return;
    sound();
    closeList();
    shell.openPath(t.path);
  };
  b.addEventListener('mousedown', (e) => {
    if (!e.target.closest('.take-act, .field')) e.preventDefault();
  });
  b.addEventListener('click', pickIt);
  b.addEventListener('dblclick', () => renameRow(t.path));
  b.addEventListener('keydown', (e) => {
    if (e.target !== b) return;
    if (e.key === 'Enter') pickIt();
    else if (e.key === 'F2') renameRow(t.path);
    else if (e.key === 'Delete') {
      e.stopPropagation();
      sound();
      removeTakes([t]);
    }
  });
  b.addEventListener('pointerdown', (e) => {
    if (!e.button && !e.target.closest('.take-act')) held = { t, b, x: e.clientX, y: e.clientY };
  });
  return b;
}
let renaming = false;
function paintTakes() {
  // a name being written stays; the list is drawn again when it is done
  if (renaming) return;
  const y = sideBody.scrollTop,
    q = (finding || '').trim().toLowerCase(),
    found = takes.filter(
      (t) => !q || t.name.toLowerCase().includes(q) || t.marks.some((m) => m.note.toLowerCase().includes(q))
    );
  takeList.replaceChildren(listPill, ...found.map(row));
  sideBody.querySelector('.take-none')?.remove();
  if (!found.length) sideBody.appendChild(el('p', 'take-none', T(q ? '未找到匹配的录音。' : '暂无录音记录。')));
  paintClear();
  sideBody.scrollTop = y;
  placeListPill();
}
// the dark block follows its row
function placeListPill() {
  const on = takeList.querySelector('.take[aria-current="true"]');
  if (!on) {
    listPill.style.opacity = 0;
    return;
  }
  const first = listPill.style.opacity !== '1';
  if (first) listPill.style.transition = 'opacity var(--t-1) var(--e-out)';
  listPill.style.opacity = '1';
  listPill.style.transform = `translateY(${on.offsetTop}px)`;
  listPill.style.height = on.offsetHeight + 'px';
  if (first) {
    void listPill.offsetWidth;
    listPill.style.transition = '';
  }
}
function renameRow(path) {
  const r = [...takeList.querySelectorAll('.take')].find((x) => x._take.path === path),
    old = r && r.querySelector('b');
  if (!old || r._take.live) return;
  renaming = true;
  const f = field(r._take.name, async (name) => {
    if (name && name !== r._take.name) await renameTake(r._take, name);
    renaming = false;
    refreshTakes();
  });
  old.replaceWith(f);
  f.start();
}
async function renameTake(t, name) {
  if (/[\\/:*?"<>|]/.test(name)) {
    say(T('文件名不能包含以下字符：\\ / : * ? " < > |'));
    return;
  }
  const open = take && take.path === t.path;
  try {
    const path = await own.renameTake(t.path, name);
    if (!open) return;
    take.path = path;
    take.name = name;
    shell.named({ path, name: path.split(/[\\/]/).pop() });
  } catch (e) {
    say(T(e === 'exists' ? '该位置已存在同名文件。' : '无法重命名此录音。'));
  }
}
async function openInAudio(t) {
  if (take && t.path === take.path) stopPlay();
  const r = await own.openInAudio(t.path);
  if (r === 'missing') say(T('未检测到 DotAny Audio 组件。'));
  else if (r === 'failed') say(T('无法唤起 DotAny Audio。'));
}
// to the recycle bin, without asking: it can be put back from there. Rows that go fold away; the rest close up
async function removeTakes(list) {
  if (take && !take.live && list.some((t) => t.path === take.path)) shell.goEmpty();
  const gone = await own.deleteTakes(list.map((t) => t.path)),
    went = list.filter((t) => gone.includes(t.path));
  if (went.length < list.length) say(T(os({ windows: '未能移至回收站。', mac: '未能移至废纸篓。' })));
  else if (went.length > 1)
    say(T(os({ windows: '{n} 段录音已移至回收站。', mac: '{n} 段录音已移至废纸篓。' }), { n: went.length }));
  else say(T(os({ windows: '「{name}」已移至回收站。', mac: '「{name}」已移至废纸篓。' }), { name: went[0].name }));
  const rows = [...takeList.querySelectorAll('.take')].filter((r) => gone.includes(r._take.path));
  if (reduce || !rows.length) {
    refreshTakes();
    return;
  }
  await Promise.all(
    rows.map((r) => {
      r.style.pointerEvents = 'none';
      r.style.overflow = 'hidden';
      const from = { height: r.offsetHeight + 'px', opacity: 1 },
        flat = { height: 0, opacity: 0, paddingTop: 0, paddingBottom: 0, minHeight: 0 };
      return r.animate([from, flat], MOVE).finished.then(
        () => r.remove(),
        () => {}
      );
    })
  );
  refreshTakes();
}
function askClear() {
  const all = takes.filter((t) => !t.live);
  if (!all.length) return;
  askTitle.textContent = T(os({ windows: '将全部 {n} 段录音移至回收站？', mac: '将全部 {n} 段录音移至废纸篓？' }), {
    n: all.length,
  });
  askNo.textContent = T('取消');
  askYes.textContent = T('清空');
  askDo = () => removeTakes(all);
  ask.classList.add('on');
  askNo.focus();
}

// asking before the whole list goes: the family's prompt, with one way out and one way on
const ask = el('div', 'ask-wrap'),
  askBox = el('div', 'ask'),
  askTitle = el('p', 'ask-title'),
  askRow = el('div', 'ask-row'),
  askNo = el('button', 'btn soft'),
  askYes = el('button', 'btn primary');
ask.id = 'askClear';
ask.setAttribute('role', 'alertdialog');
ask.setAttribute('aria-modal', 'true');
askNo.type = askYes.type = 'button';
askNo.id = 'clearNo';
askYes.id = 'clearYes';
askRow.append(el('i', 'ask-gap'), askNo, askYes);
askBox.append(askTitle, askRow);
ask.appendChild(askBox);
document.body.appendChild(ask);
let askDo = null;
const hideAsk = () => ask.classList.remove('on');
askNo.addEventListener('click', () => {
  sound();
  hideAsk();
});
askYes.addEventListener('click', () => {
  sound();
  hideAsk();
  askDo();
});
ask.addEventListener('keydown', (e) => {
  e.stopPropagation();
  if (e.key === 'Escape') {
    sound();
    hideAsk();
  }
});

// ---------- a row dragged out is its file ----------
let held = null;
addEventListener('pointermove', (e) => {
  if (!held) return;
  if (!(e.buttons & 1)) held = null;
  else if (Math.hypot(e.clientX - held.x, e.clientY - held.y) > 5) {
    const { t, b } = held;
    held = null;
    dragOut(t, b);
  }
});
addEventListener('pointerup', () => (held = null));
let dragging = false;
async function dragOut(t, b) {
  if (dragging) return;
  dragging = true;
  b.classList.add('dragging');
  const c = card(t);
  await own
    .dragTake(t.path, Array.from(c.getContext('2d').getImageData(0, 0, c.width, c.height).data), c.width, [
      Math.round(20 * DPR),
      Math.round(22 * DPR),
    ])
    .catch(() => {});
  dragging = false;
  b.classList.remove('dragging');
}
/** What the pointer carries: the file's name on the dark block its row has when it is open. Windows fades a picture wider
 *  than 300 of the screen's points until its words can't be read, so a name with no room there goes on two lines. */
function card(t) {
  const c = document.createElement('canvas'),
    x = c.getContext('2d'),
    s = getComputedStyle(root),
    face = getComputedStyle(side).fontFamily,
    name = t.name + '.wav',
    most = Math.min(320, Math.floor(300 / DPR));
  let font = '500 13px ' + face,
    pad = 14,
    lines = [name];
  x.font = font;
  if (x.measureText(name).width > most - pad * 2 - 26) {
    font = '500 12px ' + face;
    pad = 12;
    x.font = font;
    lines = twoLines(x, name, most - pad * 2 - 26);
  }
  const w = Math.min(most, Math.ceil(Math.max(...lines.map((l) => x.measureText(l).width))) + pad * 2 + 26),
    h = lines.length > 1 ? 52 : 44;
  c.width = Math.floor(w * DPR);
  c.height = Math.round(h * DPR);
  x.scale(DPR, DPR);
  x.fillStyle = s.getPropertyValue('--text').trim();
  x.beginPath();
  x.roundRect(0, 0, w, h, 10);
  x.fill();
  x.strokeStyle = x.fillStyle = s.getPropertyValue('--bg').trim();
  x.font = font;
  x.textBaseline = 'middle';
  lines.forEach((l, i) => x.fillText(l, pad + 26, h / 2 + 0.5 + (i - (lines.length - 1) / 2) * 16));
  // the family's icon of a sound (audio-lines), a line for each of its strokes
  x.lineWidth = 1.75 * 0.75;
  x.lineCap = 'round';
  for (const [at, from, to_] of [
    [2, 10, 13],
    [6, 6, 17],
    [10, 3, 21],
    [14, 8, 15],
    [18, 5, 18],
    [22, 10, 13],
  ]) {
    x.beginPath();
    x.moveTo(pad + at * 0.75, h / 2 - 9 + from * 0.75);
    x.lineTo(pad + at * 0.75, h / 2 - 9 + to_ * 0.75);
    x.stroke();
  }
  return c;
}
/** A name on two lines no wider than `room`, broken at a space where it has one, the second ending in … when it is longer. */
function twoLines(x, name, room) {
  const fits = (l) => x.measureText(l).width <= room,
    cut = (l, end) => {
      const all = Array.from(l);
      while (all.length > 1 && !fits(all.join('') + end)) all.pop();
      return all.join('');
    };
  let first = cut(name, '');
  if (first.length < name.length && name[first.length] !== ' ' && first.lastIndexOf(' ') > 0)
    first = first.slice(0, first.lastIndexOf(' '));
  const rest = name.slice(first.length).trim();
  return !rest ? [first] : [first, fits(rest) ? rest : cut(rest, '…') + '…'];
}

// ---------- keys, after the family's ----------
function keys(e) {
  const k = e.key;
  if (k === 'Escape') {
    closeRate() || closeList();
    return;
  }
  if (/INPUT|TEXTAREA/.test(document.activeElement.tagName) || e.ctrlKey || e.metaKey || e.altKey) return;
  if (ask.classList.contains('on')) return;
  const run = {
    ' ': () => (phase === 'idle' ? startRecording() : phase === 'review' ? togglePlay() : pauseResume()),
    r: bigAction,
    m: mark,
    ...(phase === 'review' && {
      ArrowLeft: () => jump(-10),
      ArrowRight: () => jump(10),
      Delete: () => currentRow() && removeTakes([currentRow()]),
      F2: () => currentRow() && renameRow(take.path),
    }),
  }[k.length === 1 ? k.toLowerCase() : k];
  if (!run) return;
  e.preventDefault();
  sound();
  run();
}

shell.onLang(() => {
  fresh.innerHTML = icon('mic');
  fresh.append(el('span', '', T('新录音')));
  srcBox.setAttribute('aria-label', T('声源'));
  srcs.forEach(nameSrc);
  paintDock();
  paintLanes();
  drawMarks();
  paintHead();
  paintTakes();
  if (busy()) shell.setState(phase === 'rec' ? '录音中' : '已暂停');
});
new ResizeObserver(() => {
  size();
  placeListPill();
  wake();
}).observe(band);
// the list stays below the top bar, and moves down with it while a notice row is open, so the notice's buttons stay in reach
// (in the next frame: it changes the list's own height, which WebKit reports as an error from inside an observer)
new ResizeObserver(() =>
  requestAnimationFrame(() => root.style.setProperty('--chrome-now', shell.chrome.offsetHeight + 'px'))
).observe(shell.chrome);
const recolour = () => {
  syncColors();
  wake();
};
new MutationObserver(recolour).observe(root, { attributes: true, attributeFilter: ['data-theme', 'data-scheme'] });
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', recolour);

// with DOTANY_TEST set, shell.test.rec exposes the recording state and its actions, so that an automated test can read and
// drive it
shell.test.rec = {
  get phase() {
    return phase;
  },
  get take() {
    return take;
  },
  get takes() {
    return takes;
  },
  get playhead() {
    return playhead;
  },
  get playing() {
    return playing;
  },
  get player() {
    return player();
  },
  get sources() {
    return srcs.map((s) => ({ id: s.id, on: s.on, loud: s.loud, level: level(s.id) }));
  },
  refreshTakes,
  bars: () => (take ? take.all.length : 0),
};

// ---------- begin ----------
srcs = [source(MIC)];
syncColors();
size();
paintDock();
pill.getAnimations().forEach((a) => a.finish());
srcs.forEach((s) => {
  if (reduce) return;
  s.reach = 0;
  to(s, 'reach', 1);
});
paintSrcs();
own.watchSources(heardOf).then((all) => {
  if (all) {
    srcs.unshift(source(COMPUTER));
    placeSrcs(true);
  }
  syncWatch(true);
  wake();
});
refreshMics();
refreshTakes();
shell.begin();
wake();
