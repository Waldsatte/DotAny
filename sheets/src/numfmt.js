// Excel number formats: a cell's value as the text a spreadsheet shows for it. A format code has up to four sections
// (positive; negative; zero; text) or sections chosen by conditions ([>100]), each with an optional colour, and holds
// digit placeholders, dates and times, fractions, scientific notation, literal text and padding. Compiled formats are
// cached, since drawing a sheet formats every visible cell.
import { epoch } from './sheet.js';

// ---------- built-in formats (the ids a file may use without writing the code out), as Excel shows them in zh-CN ----------
const BUILTIN = {
  0: 'General',
  1: '0',
  2: '0.00',
  3: '#,##0',
  4: '#,##0.00',
  5: '"¥"#,##0;"¥"\\-#,##0',
  6: '"¥"#,##0;[Red]"¥"\\-#,##0',
  7: '"¥"#,##0.00;"¥"\\-#,##0.00',
  8: '"¥"#,##0.00;[Red]"¥"\\-#,##0.00',
  9: '0%',
  10: '0.00%',
  11: '0.00E+00',
  12: '# ?/?',
  13: '# ??/??',
  14: 'yyyy/m/d',
  15: 'd-mmm-yy',
  16: 'd-mmm',
  17: 'mmm-yy',
  18: 'h:mm AM/PM',
  19: 'h:mm:ss AM/PM',
  20: 'h:mm',
  21: 'h:mm:ss',
  22: 'yyyy/m/d h:mm',
  27: 'yyyy"年"m"月"',
  28: 'm"月"d"日"',
  29: 'm"月"d"日"',
  30: 'm-d-yy',
  31: 'yyyy"年"m"月"d"日"',
  32: 'h"时"mm"分"',
  33: 'h"时"mm"分"ss"秒"',
  34: '上午/下午h"时"mm"分"',
  35: '上午/下午h"时"mm"分"ss"秒"',
  36: 'yyyy"年"m"月"',
  37: '#,##0;\\-#,##0',
  38: '#,##0;[Red]\\-#,##0',
  39: '#,##0.00;\\-#,##0.00',
  40: '#,##0.00;[Red]\\-#,##0.00',
  41: '_ * #,##0_ ;_ * \\-#,##0_ ;_ * "-"_ ;_ @_ ',
  42: '_ "¥"* #,##0_ ;_ "¥"* \\-#,##0_ ;_ "¥"* "-"_ ;_ @_ ',
  43: '_ * #,##0.00_ ;_ * \\-#,##0.00_ ;_ * "-"??_ ;_ @_ ',
  44: '_ "¥"* #,##0.00_ ;_ "¥"* \\-#,##0.00_ ;_ "¥"* "-"??_ ;_ @_ ',
  45: 'mm:ss',
  46: '[h]:mm:ss',
  47: 'mm:ss.0',
  48: '##0.0E+0',
  49: '@',
  50: 'yyyy"年"m"月"',
  51: 'm"月"d"日"',
  52: 'yyyy"年"m"月"',
  53: 'm"月"d"日"',
  54: 'm"月"d"日"',
  55: '上午/下午h"时"mm"分"',
  56: '上午/下午h"时"mm"分"ss"秒"',
  57: 'yyyy"年"m"月"',
  58: 'm"月"d"日"',
};
// the four that follow how the system writes a negative amount: a minus, but parentheses in the United States
const PARENS = {
  37: '#,##0_);(#,##0)',
  38: '#,##0_);[Red](#,##0)',
  39: '#,##0.00_);(#,##0.00)',
  40: '#,##0.00_);[Red](#,##0.00)',
};
/** Set by the window: whether negative amounts are written in parentheses (its language is English). */
export const system = { parens: false };
/** The format code of a built-in number format id (0-58), or null for an id that has none. */
export const builtinFormat = (id) => (system.parens && PARENS[id]) || (BUILTIN[id] ?? null);

// ---------- colours ----------
const NAMED = {
  black: '#000000',
  blue: '#0000ff',
  cyan: '#00ffff',
  green: '#00ff00',
  magenta: '#ff00ff',
  red: '#ff0000',
  white: '#ffffff',
  yellow: '#ffff00',
  黑色: '#000000',
  蓝色: '#0000ff',
  青色: '#00ffff',
  绿色: '#00ff00',
  洋红: '#ff00ff',
  红色: '#ff0000',
  白色: '#ffffff',
  黄色: '#ffff00',
};
/** The 56 colours [Color1]..[Color56] name (the legacy palette, indexed colours 8-63), as '#rrggbb'. */
export const PALETTE56 = [
  '000000',
  'FFFFFF',
  'FF0000',
  '00FF00',
  '0000FF',
  'FFFF00',
  'FF00FF',
  '00FFFF',
  '800000',
  '008000',
  '000080',
  '808000',
  '800080',
  '008080',
  'C0C0C0',
  '808080',
  '9999FF',
  '993366',
  'FFFFCC',
  'CCFFFF',
  '660066',
  'FF8080',
  '0066CC',
  'CCCCFF',
  '000080',
  'FF00FF',
  'FFFF00',
  '00FFFF',
  '800080',
  '800000',
  '008080',
  '0000FF',
  '00CCFF',
  'CCFFFF',
  'CCFFCC',
  'FFFF99',
  '99CCFF',
  'FF99CC',
  'CC99FF',
  'FFCC99',
  '3366FF',
  '33CCCC',
  '99CC00',
  'FFCC00',
  'FF9900',
  'FF6600',
  '666699',
  '969696',
  '003366',
  '339966',
  '003300',
  '333300',
  '993300',
  '993366',
  '333399',
  '333333',
].map((h) => '#' + h.toLowerCase());

// ---------- words of a locale ----------
const WORDS = {
  en: {
    mon: [
      'January',
      'February',
      'March',
      'April',
      'May',
      'June',
      'July',
      'August',
      'September',
      'October',
      'November',
      'December',
    ],
    day: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
    am: 'AM',
    pm: 'PM',
  },
  zh: {
    mon: ['一月', '二月', '三月', '四月', '五月', '六月', '七月', '八月', '九月', '十月', '十一月', '十二月'],
    monShort: ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月'],
    day: ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'],
    dayShort: ['周日', '周一', '周二', '周三', '周四', '周五', '周六'],
    am: '上午',
    pm: '下午',
  },
};
const CN_DAY = ['日', '一', '二', '三', '四', '五', '六'];
// the long date and the time as the system writes them, which is all that [$-F800] and [$-F400] mean: what follows them
// in a code is only what a program without these shows
const SYSTEM = {
  en: ['dddd, mmmm d, yyyy', 'h:mm:ss AM/PM'],
  zh: ['yyyy"年"m"月"d"日"', 'h:mm:ss'],
};
// the language of a locale id written in a [$-xxx] tag (hex LCID): 804, 404, C04, 1004, 1404 are Chinese, 409 English
const localeOf = (tag) => {
  const m = /([0-9a-fA-F]+)$/.exec(String(tag || ''));
  if (!m) return /^zh/i.test(tag) ? 'zh' : /^en/i.test(tag) ? 'en' : null;
  const lang = parseInt(m[1], 16) & 0x3ff;
  return lang === 4 ? 'zh' : lang === 9 ? 'en' : null;
};

// ---------- Chinese numerals ([DBNum1], [DBNum2], [DBNum3]) ----------
const CN = {
  1: { d: '〇一二三四五六七八九', u: ['', '十', '百', '千'], big: ['', '万', '亿', '兆'] },
  2: { d: '零壹贰叁肆伍陆柒捌玖', u: ['', '拾', '佰', '仟'], big: ['', '万', '亿', '兆'] },
};
function cnInteger(s, kind) {
  const t = CN[kind];
  s = s.replace(/^0+(?=\d)/, '');
  if (s === '0') return t.d[0];
  const zero = kind === 1 ? '〇' : '零';
  const groups = [];
  for (let i = s.length; i > 0; i -= 4) groups.unshift(s.slice(Math.max(0, i - 4), i));
  // a zero is read where zeros stand between two read digits: inside a group, before a group that starts with zeros,
  // and for a whole group of zeros; not for zeros that end a group when the next one starts with a digit
  let out = '',
    zeroWanted = false,
    skipped = false;
  groups.forEach((g, gi) => {
    const big = t.big[groups.length - 1 - gi] || '';
    if (/^0+$/.test(g)) {
      if (out) {
        zeroWanted = true;
        skipped = true;
      }
      return;
    }
    if (g[0] !== '0' && !skipped) zeroWanted = false;
    skipped = false;
    let part = '';
    for (let i = 0; i < g.length; i++) {
      const dgt = +g[i];
      if (dgt === 0) {
        if (out || part) zeroWanted = true;
        continue;
      }
      if (zeroWanted && (out || part)) part += zero;
      zeroWanted = false;
      part += t.d[dgt] + t.u[g.length - 1 - i];
    }
    out += part + big;
  });
  // 一十二 reads as 十二, 一十万 as 十万
  if (kind === 1 && groups[0].length === 2 && out.startsWith('一十')) out = out.slice(1);
  return out;
}
const cnDigits = (s, kind) =>
  kind === 3
    ? s.replace(/[0-9]/g, (d) => String.fromCharCode(0xff10 + +d))
    : s.replace(/[0-9]/g, (d) => (kind === 1 ? CN[1].d : CN[2].d)[+d]);
// every number in a text in Chinese numerals: whole numbers with their units, decimals digit by digit
const cnNumber = (text, kind) =>
  kind === 3
    ? cnDigits(text, 3)
    : text.replace(/\d+(?:,\d{3})*(\.\d+)?/g, (m) => {
        const [i, d] = m.replace(/,/g, '').split('.');
        return cnInteger(i, kind) + (d != null ? '.' + cnDigits(d, kind) : '');
      });

// ---------- reading a format code ----------
// the sections of a code, split at semicolons outside quotes, brackets and escapes
function splitSections(code) {
  const out = [];
  let cur = '';
  for (let i = 0; i < code.length; i++) {
    const ch = code[i];
    if (ch === '"') {
      const j = code.indexOf('"', i + 1);
      const end = j < 0 ? code.length : j + 1;
      cur += code.slice(i, end);
      i = end - 1;
    } else if (ch === '\\' || ch === '_' || ch === '*') {
      cur += code.slice(i, i + 2);
      i++;
    } else if (ch === '[') {
      const j = code.indexOf(']', i + 1);
      const end = j < 0 ? code.length : j + 1;
      cur += code.slice(i, end);
      i = end - 1;
    } else if (ch === ';') {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

const DATE_CH = /[yYmMdDhHsSaAbBeEgG]/;
// one section's tokens
function tokenize(sec) {
  const toks = [];
  let i = 0;
  const lit = (s) => {
    const last = toks[toks.length - 1];
    if (last && last.t === 'lit') last.s += s;
    else toks.push({ t: 'lit', s });
  };
  while (i < sec.length) {
    const ch = sec[i],
      rest = sec.slice(i);
    if (ch === '"') {
      const j = sec.indexOf('"', i + 1),
        end = j < 0 ? sec.length : j;
      lit(sec.slice(i + 1, end));
      i = end + 1;
    } else if (ch === '\\') {
      lit(sec[i + 1] || '');
      i += 2;
    } else if (ch === '_') {
      // room for a character: a space here
      lit(' ');
      i += 2;
    } else if (ch === '*') {
      // fill the cell with the next character: shown once
      if (i + 1 < sec.length) toks.push({ t: 'fill', s: sec[i + 1] });
      i += 2;
    } else if (ch === '[') {
      const j = sec.indexOf(']', i + 1),
        end = j < 0 ? sec.length : j;
      toks.push({ t: 'br', s: sec.slice(i + 1, end) });
      i = end + 1;
    } else if (/^general/i.test(rest)) {
      toks.push({ t: 'gen' });
      i += 7;
    } else if (/^(am\/pm|a\/p)/i.test(rest)) {
      const m = /^(am\/pm|a\/p)/i.exec(rest)[0];
      toks.push({ t: 'ampm', s: m });
      i += m.length;
    } else if (rest.startsWith('上午/下午')) {
      toks.push({ t: 'ampm', s: '上午/下午' });
      i += 5;
    } else if (/^[eE][+-]/.test(rest) && /[0#?]/.test(sec.slice(i + 2, i + 3))) {
      toks.push({ t: 'exp', sign: rest[1] });
      i += 2;
    } else if (ch === '0' || ch === '#' || ch === '?') {
      toks.push({ t: 'ph', s: ch });
      i++;
    } else if (ch === '.' || ch === ',' || ch === '%' || ch === '/' || ch === '@') {
      toks.push({ t: ch });
      i++;
    } else if (DATE_CH.test(ch)) {
      let j = i;
      const low = ch.toLowerCase();
      while (j < sec.length && sec[j].toLowerCase() === low) j++;
      toks.push({ t: 'dt', c: low, n: j - i });
      i = j;
    } else if (/[1-9]/.test(ch)) {
      // a digit other than 0: a fixed denominator (# ?/8) or plain text
      let j = i;
      while (j < sec.length && /[0-9]/.test(sec[j])) j++;
      toks.push({ t: 'num', s: sec.slice(i, j) });
      i = j;
    } else {
      lit(ch);
      i++;
    }
  }
  return toks;
}

const COND = /^(<=|>=|<>|<|>|=)\s*(-?\d*\.?\d+(?:[eE][+-]?\d+)?)$/;
// one section, compiled
function compileSection(sec) {
  const toks = tokenize(sec);
  const out = { toks: [], color: null, cond: null, dbnum: 0, locale: null, elapsed: false };
  for (const t of toks) {
    if (t.t !== 'br') {
      out.toks.push(t);
      continue;
    }
    const b = t.s.trim(),
      low = b.toLowerCase();
    let m;
    if (NAMED[low] || NAMED[b]) out.color = NAMED[low] || NAMED[b];
    else if ((m = /^(?:color|颜色)\s*(\d+)$/i.exec(b))) out.color = PALETTE56[+m[1] - 1] || null;
    else if ((m = COND.exec(b))) out.cond = { op: m[1], v: +m[2] };
    else if ((m = /^\$([^-]*)(?:-(.*))?$/.exec(b))) {
      // a currency symbol and a locale: [$¥-804], [$-409], [$USD]
      if (m[1]) out.toks.push({ t: 'lit', s: m[1] });
      if (m[2]) out.locale = localeOf(m[2]);
    } else if ((m = /^(h+|m+|s+)$/i.exec(b))) {
      out.toks.push({ t: 'el', c: m[1][0].toLowerCase(), n: m[1].length });
      out.elapsed = true;
    } else if ((m = /^dbnum([123])$/i.exec(b))) out.dbnum = +m[1];
    // [NatNum..], [$-F800] long date and the rest: nothing to show
  }
  // dates and times, numbers, text, or literal text only
  const has = (f) => out.toks.some(f);
  if (has((t) => t.t === '@')) out.kind = 'text';
  else if (out.elapsed || has((t) => t.t === 'dt' || t.t === 'ampm')) out.kind = 'date';
  else if (has((t) => t.t === 'gen')) out.kind = 'general';
  else if (has((t) => t.t === 'ph')) out.kind = 'number';
  else out.kind = 'lit';
  if (out.kind === 'date') prepareDate(out);
  else if (out.kind === 'number') prepareNumber(out);
  else if (out.kind === 'text' || out.kind === 'lit' || out.kind === 'general') {
    // a number-like token in a text section is text
    out.toks = out.toks.map((t) =>
      t.t === 'ph' || t.t === 'num' || t.t === '.' || t.t === ',' || t.t === '%' || t.t === '/' || t.t === 'exp'
        ? { t: 'lit', s: t.s ?? (t.t === 'exp' ? 'E' + t.sign : t.t) }
        : t.t === 'dt'
          ? { t: 'lit', s: t.c.repeat(t.n) }
          : t
    );
  }
  return out;
}

// dates: which m is a month and which a minute, how many digits of a second, 12 hours or 24
function prepareDate(sec) {
  const toks = sec.toks;
  const isDate = (t) => t.t === 'dt' || t.t === 'el' || t.t === 'ampm';
  sec.h12 = toks.some((t) => t.t === 'ampm');
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.t !== 'dt' || t.c !== 'm' || t.n > 2) continue;
    let prev = null,
      next = null;
    for (let j = i - 1; j >= 0; j--)
      if (isDate(toks[j])) {
        prev = toks[j];
        break;
      }
    for (let j = i + 1; j < toks.length; j++)
      if (isDate(toks[j])) {
        next = toks[j];
        break;
      }
    if ((prev && prev.c === 'h') || (next && next.c === 's')) t.minute = true;
  }
  // .0, .00, .000 after the seconds: tenths, hundredths, thousandths
  sec.frac = 0;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.t === '.' && i > 0 && toks[i - 1].c === 's') {
      let n = 0;
      while (toks[i + 1 + n] && toks[i + 1 + n].t === 'ph' && toks[i + 1 + n].s === '0') n++;
      if (n) {
        toks.splice(i, 1 + n, { t: 'sub', n: Math.min(n, 3) });
        sec.frac = Math.max(sec.frac, Math.min(n, 3));
      }
    }
  }
  sec.toks = toks.map((t) =>
    t.t === 'ph' || t.t === ',' || t.t === '.' || t.t === '/' || t.t === '%' || t.t === 'num' || t.t === 'gen'
      ? { t: 'lit', s: t.t === 'gen' ? 'General' : (t.s ?? t.t) }
      : t
  );
}

// numbers: where the integer digits, the decimals, an exponent or a fraction sit among the literal text
function prepareNumber(sec) {
  const toks = sec.toks;
  let pct = 0,
    scale = 0,
    thousands = false;
  const phIdx = toks.map((t, i) => (t.t === 'ph' ? i : -1)).filter((i) => i >= 0);
  const firstPh = phIdx[0],
    lastPh = phIdx[phIdx.length - 1];
  const slash = toks.findIndex((t) => t.t === '/');
  const exp = toks.findIndex((t) => t.t === 'exp');
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.t === '%') pct++;
    if (t.t !== ',') continue;
    const before = toks[i - 1],
      after = toks[i + 1];
    const isPh = (x) => x && x.t === 'ph';
    if (isPh(before) && isPh(after) && i > firstPh && i < lastPh) {
      if (exp < 0 || i < exp) thousands = true;
      t.t = 'skip';
    } else if (i > firstPh && (exp < 0 || i < exp)) {
      // commas after the last digit placeholder of the number: each one divides by a thousand
      let j = i;
      while (j > 0 && toks[j - 1].t === ',') j--;
      if (isPh(toks[j - 1]) || toks[j - 1].t === '.' || toks[j - 1].t === 'skip') {
        scale++;
        t.t = 'skip';
      } else {
        t.t = 'lit';
        t.s = ',';
      }
    } else {
      t.t = 'lit';
      t.s = ',';
    }
  }
  sec.pct = pct;
  sec.scale = scale;
  sec.thousands = thousands;
  for (const t of toks)
    if (t.t === '%') {
      t.t = 'lit';
      t.s = '%';
    }
  if (slash > firstPh && slash >= 0 && slash < toks.length - 1) {
    // a fraction: [whole] numerator/denominator
    const isDen = (t) => t.t === 'ph' || t.t === 'num';
    let ns = slash - 1;
    while (ns >= 0 && toks[ns].t === 'ph') ns--;
    let de = slash + 1;
    while (de < toks.length && isDen(toks[de])) de++;
    const numPh = toks.slice(ns + 1, slash),
      denPh = toks.slice(slash + 1, de);
    if (numPh.length && denPh.length) {
      const fixed = denPh.find((t) => t.t === 'num');
      sec.frac = {
        whole: toks.slice(0, ns + 1).filter((t) => t.t === 'ph'),
        num: numPh,
        den: denPh,
        fixed: fixed ? +denPh.map((t) => (t.t === 'num' ? t.s : t.s === '?' || t.s === '#' ? '' : t.s)).join('') : 0,
        maxDen: Math.pow(10, denPh.filter((t) => t.t === 'ph').length) - 1,
        numAt: ns + 1,
        denEnd: de,
      };
      return;
    }
  }
  sec.frac = null;
  // outside a fraction a slash or a digit is text
  for (const t of toks)
    if (t.t === '/' || t.t === 'num') {
      t.s = t.t === '/' ? '/' : t.s;
      t.t = 'lit';
    }
  const dot = toks.findIndex((t, i) => t.t === '.' && i >= firstPh - 1 && (exp < 0 || i < exp));
  const intEnd = dot >= 0 ? dot : exp >= 0 ? exp : lastPh + 1;
  sec.intPh = toks.slice(0, intEnd).filter((t) => t.t === 'ph').length;
  sec.intHash = toks.slice(0, intEnd).some((t) => t.t === 'ph' && t.s === '#');
  sec.decPh = dot >= 0 ? toks.slice(dot + 1, exp >= 0 ? exp : toks.length).filter((t) => t.t === 'ph').length : 0;
  sec.dot = dot;
  sec.exp = exp;
  sec.expPh = exp >= 0 ? toks.slice(exp + 1).filter((t) => t.t === 'ph').length : 0;
  sec.intEnd = intEnd;
}

const cache = new Map();
/** A compiled format code: its sections and their kinds. */
function compile(code) {
  let f = cache.get(code);
  if (f) return f;
  const secs = splitSections(code == null || code === '' ? 'General' : String(code)).map(compileSection);
  f = { secs };
  // a text section: the fourth, or a lone one with @
  f.text = secs.length >= 4 ? secs[3] : secs.find((s) => s.kind === 'text') || null;
  f.num = secs.filter((s, i) => i < 3 && s.kind !== 'text');
  if (!f.num.length) f.num = [compileSection('General')];
  if (cache.size > 2000) cache.clear();
  cache.set(code, f);
  return f;
}

// ---------- numbers as digits ----------
// Excel keeps 15 significant digits; rounding goes half away from zero on the decimal digits as written
function fixed(a, d) {
  a = +a.toPrecision(15);
  if (a >= 1e21) return BigInt(Math.round(a)).toString() + (d ? '.' + '0'.repeat(d) : '');
  // past 15 digits there is nothing left to round
  if (a >= 1e15 || a * Math.pow(10, d) >= 1e20) return a.toFixed(Math.min(d, 100));
  const s = String(a);
  if (s.includes('e')) return a.toFixed(Math.min(d, 100));
  const r = Math.round(+(s + 'e' + d));
  return (+(r + 'e-' + d)).toFixed(d);
}

/** Excel's General: up to 11 characters, scientific for the very large and the very small. */
export function general(v) {
  if (!Number.isFinite(v)) return String(v);
  if (v === 0) return '0';
  const a = Math.abs(+Math.abs(v).toPrecision(15)),
    neg = v < 0 ? '-' : '';
  const V = Math.floor(Math.log10(a));
  const trim = (s) => (s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s);
  const sci = () => {
    const m = /^(\d(?:\.\d+)?)e([+-])(\d+)$/.exec(a.toExponential(5));
    return trim(m[1]) + 'E' + m[2] + m[3].padStart(2, '0');
  };
  let o;
  // a small number written out in full where that takes no more room than eleven characters: 0.00001, not 1E-05
  const full = V < -4 && V > -10 ? a.toFixed(9) : '';
  if (full && +full === a) o = trim(full);
  else if (V < -4 || V > 10) o = sci();
  else if (V < 0) o = trim(a.toPrecision(10 + V));
  else o = trim(fixed(a, Math.max(0, 9 - V)));
  if (o.length > 11 && !o.includes('E')) o = sci();
  return neg + o;
}

// the integer part of a number placed into its placeholders, literal text between them kept in place
function placeInt(sec, toks, digits) {
  // digits: the integer's digits without leading zeros ('' for zero)
  const ph = [];
  toks.forEach((t, i) => t.t === 'ph' && ph.push(i));
  const n = ph.length;
  if (!n) return digits + toks.map((t) => (t.t === 'lit' || t.t === 'fill' ? t.s : '')).join('');
  const out = [];
  let extra = digits.length > n ? digits.slice(0, digits.length - n) : '';
  const tail = digits.length > n ? digits.slice(digits.length - n) : digits.padStart(n, '\u0000');
  // position of each placeholder counted from the units
  let k = 0;
  const emitDigit = (ch, pos) => {
    out.push(ch);
    if (sec.thousands && pos > 0 && pos % 3 === 0 && /\d/.test(ch)) out.push(',');
  };
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.t === 'ph') {
      const pos = n - 1 - k;
      if (k === 0 && extra) {
        for (let e = 0; e < extra.length; e++) emitDigit(extra[e], pos + extra.length - e);
        extra = '';
      }
      const d = tail[k];
      k++;
      if (d !== '\u0000') emitDigit(d, pos);
      else if (t.s === '0') emitDigit('0', pos);
      else if (t.s === '?') out.push(' ');
    } else if (t.t === 'lit') out.push(t.s);
    else if (t.t === 'fill') out.push(t.s);
  }
  return out.join('');
}

function placeDec(toks, digits) {
  // digits: exactly as many decimals as placeholders; trailing zeros fall away where the placeholder is # or ?
  const ph = [];
  toks.forEach((t, i) => t.t === 'ph' && ph.push(i));
  const ds = digits.split('');
  for (let j = ph.length - 1; j >= 0; j--) {
    if (ds[j] !== '0') break;
    const p = toks[ph[j]].s;
    if (p === '#') ds[j] = '';
    else if (p === '?') ds[j] = ' ';
    else break;
  }
  let k = 0;
  return toks.map((t) => (t.t === 'ph' ? ds[k++] : t.t === 'lit' || t.t === 'fill' ? t.s : '')).join('');
}

// the closest fraction with a denominator up to `max`
function nearest(x, max) {
  let [p0, q0, p1, q1] = [0, 1, 1, 0];
  let a = x;
  for (let i = 0; i < 64; i++) {
    const ai = Math.floor(a);
    const p2 = ai * p1 + p0,
      q2 = ai * q1 + q0;
    if (q2 > max) {
      // the best semiconvergent within reach
      const k = Math.floor((max - q0) / q1);
      const ps = k * p1 + p0,
        qs = k * q1 + q0;
      if (qs > 0 && Math.abs(x - ps / qs) < Math.abs(x - p1 / q1)) return [ps, qs];
      return [p1, q1];
    }
    [p0, q0, p1, q1] = [p1, q1, p2, q2];
    if (Math.abs(a - ai) < 1e-12) break;
    a = 1 / (a - ai);
  }
  return [p1, q1];
}

function fmtNumber(sec, v) {
  let a = (Math.abs(v) * Math.pow(100, sec.pct)) / Math.pow(1000, sec.scale);
  const toks = sec.toks;
  if (sec.frac) return fmtFraction(sec, a);
  if (sec.exp >= 0) {
    const ip = Math.max(1, sec.intPh);
    let e = 0;
    if (a !== 0) {
      e = Math.floor(Math.log10(a));
      if (sec.intHash && sec.intPh > 1) e = Math.floor(e / sec.intPh) * sec.intPh;
      else e = e - ip + 1;
    }
    let m = a / Math.pow(10, e);
    let ms = fixed(m, sec.decPh);
    // 9.999 rounding up to 10.00: one more power of ten
    if (+ms >= Math.pow(10, sec.intHash && sec.intPh > 1 ? sec.intPh : ip) && a !== 0) {
      e += sec.intHash && sec.intPh > 1 ? sec.intPh : 1;
      m = a / Math.pow(10, e);
      ms = fixed(m, sec.decPh);
    }
    const [ip_, dp] = ms.split('.');
    const intTxt = placeInt(sec, toks.slice(0, sec.intEnd), ip_ === '0' ? '' : ip_);
    const decTxt = sec.dot >= 0 ? '.' + placeDec(toks.slice(sec.dot + 1, sec.exp), dp || '') : '';
    const et = toks[sec.exp];
    const sign = e < 0 ? '-' : et.sign === '+' ? '+' : '';
    const expToks = toks.slice(sec.exp + 1);
    const ed = String(Math.abs(e));
    const expTxt = 'E' + sign + placeInt({ thousands: false }, expToks, ed === '0' ? '' : ed);
    return intTxt + decTxt + expTxt;
  }
  const s = fixed(a, sec.decPh);
  const [ip_, dp] = s.split('.');
  const intToks = toks.slice(0, sec.intEnd);
  let intTxt = placeInt(sec, intToks, ip_ === '0' ? '' : ip_);
  let decTxt = sec.dot >= 0 ? '.' + placeDec(toks.slice(sec.dot + 1), dp || '') : '';
  // literal text after the integer when there are no decimals
  if (sec.dot < 0)
    decTxt = toks
      .slice(sec.intEnd)
      .map((t) => (t.t === 'lit' || t.t === 'fill' ? t.s : ''))
      .join('');
  return intTxt + decTxt;
}

function fmtFraction(sec, a) {
  const f = sec.frac,
    toks = sec.toks;
  let whole = Math.floor(a),
    rest = a - whole;
  let n, d;
  if (f.fixed) {
    d = f.fixed;
    n = Math.round(rest * d);
  } else [n, d] = nearest(rest, Math.max(1, f.maxDen));
  if (n === d && d) {
    whole++;
    n = 0;
  }
  if (!f.whole.length) {
    n += whole * d;
    whole = 0;
  }
  // short numbers padded where the placeholder is 0 (a zero) or ? (a space): numerators on the left, denominators right
  const padChar = (p) => (p.s === '0' ? '0' : p.s === '?' ? ' ' : '');
  const pad = (str, ph, left) => {
    const list = ph.filter((t) => t.t === 'ph');
    if (str.length >= list.length) return str;
    const fill = left
      ? list
          .slice(0, list.length - str.length)
          .map(padChar)
          .join('')
      : list.slice(str.length).map(padChar).join('');
    return left ? fill + str : str + fill;
  };
  const before = toks.slice(0, f.numAt);
  const after = toks.slice(f.denEnd);
  const litOf = (list) => list.map((t) => (t.t === 'lit' || t.t === 'fill' ? t.s : '')).join('');
  let wholeTxt = '';
  if (f.whole.length) {
    const wToks = before.filter((t, i) => i < before.length && t.t !== 'skip');
    // the whole part and the text between it and the numerator
    const lastW = wToks.map((t) => t.t).lastIndexOf('ph');
    const head = wToks.slice(0, lastW + 1),
      gap = wToks.slice(lastW + 1);
    const shown = whole ? String(whole) : n ? '' : '0';
    wholeTxt = placeInt({ thousands: sec.thousands }, head, shown === '0' && !n ? '0' : shown);
    if (!whole && n && !head.some((t) => t.t === 'ph' && t.s === '0')) wholeTxt = wholeTxt.replace(/\S/g, ' ');
    if (n) wholeTxt += litOf(gap);
    else wholeTxt += litOf(gap).replace(/./g, ' ');
  } else wholeTxt = litOf(before);
  if (!n && f.whole.length) {
    // no fraction: blanks where it would be
    const w = f.num.length + 1 + f.den.length;
    return wholeTxt + ' '.repeat(w) + litOf(after);
  }
  const numTxt = pad(String(n), f.num, true);
  const denTxt = f.fixed ? String(d) : pad(String(d), f.den, false);
  return wholeTxt + numTxt + '/' + denTxt + litOf(after);
}

// ---------- dates ----------
/** A serial day number as { y, m, d, wd (0 = Sunday), H, M, S, ms }, as Excel counts it (1900's leap day included). */
export function serialParts(v, sys1904 = epoch.base === 24107, frac = 0) {
  // round to the precision shown: whole seconds, or tenths to thousandths
  const unit = 86400 * Math.pow(10, frac);
  const t = Math.round(v * unit) / unit;
  const day = Math.floor(t);
  let ms = Math.round((t - day) * 86400000);
  const H = Math.floor(ms / 3600000),
    M = Math.floor((ms % 3600000) / 60000),
    S = Math.floor((ms % 60000) / 1000);
  ms = ms % 1000;
  let y, m, d, wd;
  if (sys1904) {
    const dt = new Date(Date.UTC(1904, 0, 1) + day * 86400000);
    [y, m, d] = [dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate()];
    wd = (((day + 5) % 7) + 7) % 7;
  } else {
    wd = (((day + 6) % 7) + 7) % 7;
    if (day === 0) [y, m, d] = [1900, 1, 0];
    else if (day === 60) [y, m, d] = [1900, 2, 29];
    else {
      const dt = new Date(Date.UTC(1899, 11, day < 60 ? 31 : 30) + day * 86400000);
      [y, m, d] = [dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate()];
    }
  }
  return { y, m, d, wd, H, M, S, ms, day };
}

function fmtDate(sec, v, opts) {
  const sys1904 = opts.date1904 != null ? !!opts.date1904 : epoch.base === 24107;
  if (v < 0 || v > 2958465.99999) return null;
  const p = serialParts(v, sys1904, sec.frac || 0);
  // month and day names and AM/PM are English in every edition of Excel unless the code names a language; Chinese has
  // codes of its own for its day names (aaa, aaaa)
  const lang = sec.locale || 'en';
  const W = WORDS[lang] || WORDS.en;
  const two = (n) => String(n).padStart(2, '0');
  const db = sec.dbnum;
  const unitNum = (n) => (db ? cnNumber(String(n), db) : String(n));
  const digitNum = (s) => (db ? cnDigits(s, db) : s);
  // elapsed: the largest unit counts the whole time
  const totalMs = Math.round(v * 86400 * Math.pow(10, sec.frac || 0)) * (1000 / Math.pow(10, sec.frac || 0));
  let out = '';
  for (const t of sec.toks) {
    if (t.t === 'lit' || t.t === 'fill') out += t.s;
    else if (t.t === 'el') {
      const n =
        t.c === 'h'
          ? Math.floor(totalMs / 3600000)
          : t.c === 'm'
            ? Math.floor(totalMs / 60000)
            : Math.floor(totalMs / 1000);
      out += digitNum(String(n).padStart(t.n, '0'));
    } else if (t.t === 'sub') out += '.' + String(p.ms).padStart(3, '0').slice(0, t.n);
    else if (t.t === 'ampm') {
      const pm = p.H >= 12;
      if (t.s === '上午/下午') out += pm ? '下午' : '上午';
      else if (t.s.length === 3) out += pm ? t.s[2] : t.s[0];
      else {
        const w = lang === 'zh' ? (pm ? W.pm : W.am) : pm ? 'PM' : 'AM';
        out += t.s === t.s.toLowerCase() && lang !== 'zh' ? w.toLowerCase() : w;
      }
    } else if (t.t === 'dt') {
      const n = t.n;
      switch (t.c) {
        case 'y':
        case 'e':
          if (t.c === 'e' || n > 2) out += digitNum(String(p.y));
          else out += digitNum(two(p.y % 100));
          break;
        case 'b':
          out += digitNum(n > 2 ? String(p.y + 543) : two((p.y + 543) % 100));
          break;
        case 'g':
          break;
        case 'm':
          if (t.minute) out += n > 1 ? (db ? unitNum(p.M) : two(p.M)) : unitNum(p.M);
          else if (n === 1) out += unitNum(p.m);
          else if (n === 2) out += db ? unitNum(p.m) : two(p.m);
          else if (n === 3) out += lang === 'zh' ? W.monShort[p.m - 1] : W.mon[p.m - 1].slice(0, 3);
          else if (n === 5) out += lang === 'zh' ? W.mon[p.m - 1] : W.mon[p.m - 1][0];
          else out += W.mon[p.m - 1];
          break;
        case 'd':
          if (n === 1) out += unitNum(p.d);
          else if (n === 2) out += db ? unitNum(p.d) : two(p.d);
          else if (n === 3) out += lang === 'zh' ? W.dayShort[p.wd] : W.day[p.wd].slice(0, 3);
          else out += W.day[p.wd];
          break;
        case 'a':
          // aaa: 一, aaaa: 星期一
          out += n >= 4 ? '星期' + CN_DAY[p.wd] : n === 3 ? CN_DAY[p.wd] : 'a'.repeat(n);
          break;
        case 'h': {
          let h = p.H;
          if (sec.h12) h = h % 12 || 12;
          out += n > 1 ? (db ? unitNum(h) : two(h)) : unitNum(h);
          break;
        }
        case 's':
          out += n > 1 ? (db ? unitNum(p.S) : two(p.S)) : unitNum(p.S);
          break;
      }
    }
  }
  return out;
}

// ---------- the whole value ----------
const test = (c, v) =>
  c.op === '>'
    ? v > c.v
    : c.op === '<'
      ? v < c.v
      : c.op === '>='
        ? v >= c.v
        : c.op === '<='
          ? v <= c.v
          : c.op === '='
            ? v === c.v
            : v !== c.v;
// the section a number takes, and whether its minus sign is the section's to show
function choose(f, v) {
  const s = f.num;
  if (s.some((x) => x.cond)) {
    if (s[0].cond && test(s[0].cond, v)) return [0, true];
    if (!s[0].cond) return [0, true];
    if (s[1] && s[1].cond && test(s[1].cond, v)) return [1, false];
    if (s[1] && !s[1].cond) return s.length > 2 ? [2, true] : [1, false];
    if (s[2]) return [2, true];
    return [-1, true];
  }
  if (s.length === 1) return [0, true];
  if (s.length === 2) return v >= 0 ? [0, true] : [1, false];
  return v > 0 ? [0, true] : v < 0 ? [1, false] : [2, true];
}

/**
 * A value as a cell with number format `code` shows it: `{ text, color }`, color a '#rrggbb' from [Red] or
 * [Color10] (null when the section names none). `value`: a number, a string, a boolean, or null/'' (empty).
 * `opts.date1904`: count days from 1904 (default: sheet.js `epoch`); `opts.locale`: 'zh' or 'en' (the default), whose
 * long date and time the system's own two formats, [$-F800] and [$-F400], show.
 */
export function formatValue(value, code, opts = {}) {
  if (value == null || value === '') return { text: '', color: null };
  if (typeof value === 'boolean') return { text: value ? 'TRUE' : 'FALSE', color: null };
  const own = /\[\$-(?:x-sys(?:date|time)|F([48])00)\]/i.exec(code);
  if (own) code = SYSTEM[opts.locale === 'zh' ? 'zh' : 'en'][own[1] === '8' || /date/i.test(own[0]) ? 0 : 1];
  const f = compile(code);
  if (typeof value === 'string') {
    const t = f.text;
    if (!t) return { text: value, color: null };
    const text = t.toks.map((x) => (x.t === '@' ? value : x.t === 'lit' || x.t === 'fill' ? x.s : '')).join('');
    return { text, color: t.color };
  }
  const v = +value;
  if (!Number.isFinite(v)) return { text: String(value), color: null };
  const [i, signed] = choose(f, v);
  // none of the code's conditions is for this number: Excel shows it as with no format
  if (i < 0) return { text: general(v), color: null };
  const sec = f.num[i] || f.num[0];
  const minus = signed && v < 0 ? '-' : '';
  let text;
  if (sec.kind === 'general') {
    const g = general(signed ? v : Math.abs(v));
    text = sec.toks.map((x) => (x.t === 'gen' ? g : x.t === 'lit' || x.t === 'fill' ? x.s : '')).join('');
    if (sec.dbnum) text = cnNumber(text, sec.dbnum);
    return { text, color: sec.color };
  }
  if (sec.kind === 'date') {
    const d = fmtDate(sec, v, opts);
    if (d == null) return { text: '#'.repeat(11), color: sec.color };
    return { text: d, color: sec.color };
  }
  if (sec.kind === 'lit') {
    text = sec.toks.map((x) => (x.t === 'lit' || x.t === 'fill' ? x.s : '')).join('');
    return { text: minus + text, color: sec.color };
  }
  if (sec.kind === 'text') return { text: general(v), color: sec.color };
  text = fmtNumber(sec, v);
  // a minus only when something other than zero shows
  if (minus) text = '-' + text;
  if (sec.dbnum) text = cnNumber(text, sec.dbnum);
  return { text, color: sec.color };
}

/** Whether a format code shows dates or times (its first section has y, m, d, h, s, AM/PM or [h]). */
export function isDateFormat(code) {
  if (code == null || code === '') return false;
  return compile(code).num[0].kind === 'date';
}

/**
 * What a format code is, for a format menu to show which entry is chosen:
 * 'general' | 'number' | 'currency' | 'accounting' | 'percent' | 'date' | 'time' | 'fraction' | 'scientific' | 'text'
 * | 'custom'.
 */
export function formatKind(code) {
  if (code == null || code === '' || /^general$/i.test(String(code).trim())) return 'general';
  const f = compile(code);
  const s = f.secs[0];
  if (s.kind === 'text' && f.secs.length === 1) return 'text';
  if (s.kind === 'general') return 'general';
  if (s.kind === 'date') {
    const dateish = s.toks.some(
      (t) => t.t === 'dt' && (t.c === 'y' || t.c === 'd' || t.c === 'e' || t.c === 'a' || (t.c === 'm' && !t.minute))
    );
    return dateish ? 'date' : 'time';
  }
  if (s.kind !== 'number') return 'custom';
  if (s.frac) return 'fraction';
  if (s.exp >= 0) return 'scientific';
  if (s.pct) return 'percent';
  const lits = s.toks
    .filter((t) => t.t === 'lit')
    .map((t) => t.s)
    .join('');
  if (s.toks.some((t) => t.t === 'fill')) return 'accounting';
  if (/[$¥￥€£₩₹]|[A-Z]{3}/.test(lits)) return 'currency';
  if (/[^\s,.()\-+]/.test(lits)) return 'custom';
  return 'number';
}
