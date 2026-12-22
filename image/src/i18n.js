// DotAny Image's own words in other languages: src/lang/<code>.json, added to the family's (shared/web/lang) through the
// base. A word the family already has keeps the family's: a word that means something else here has a key of its own
// (还原::裁剪, the crop panel's Reset).
import { addTables } from '@dotany/web/i18n.js';
import en from './lang/en.json';

export { T, lang, setLang } from '@dotany/web/i18n.js';
import { size } from '@dotany/web/i18n.js';

// English is always here; every other language is loaded when chosen (shared/web/i18n.js LANGS lists them)
export const WORDS = {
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
addTables(WORDS);
// a file size, as the top line and Save As show it: whole MB from 10 MB
export const money = (b) => size(b, { wholeFrom: 10485760 });
