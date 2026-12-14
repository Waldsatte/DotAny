// What a dotany job (shared/web/job.js) is told about a paper: what it is written in, its headings (headings.js, as the
// outline lists them) and the works its bibliography holds (bib.js readBib), in the shape the command answers them.
import { plain } from './bib.js';

/**
 * main: the paper's main file; heads: headingsOf's answer; entries: readBib's answer for the bibliography the paper
 * uses (or the .bib that is open). A heading's level counts from 1 at the paper's highest level; its line is in its
 * own file.
 */
export function infoOf(main, heads, entries) {
  const kind = /\.bib$/i.test(main) ? 'bib' : /\.typ$/i.test(main) ? 'typst' : 'latex';
  const top = heads.length ? Math.min(...heads.map((h) => h.lv)) : 0;
  return {
    kind,
    sections: heads.map((h) => {
      const s = { level: h.lv - top + 1, title: h.title.trim(), line: h.line, file: h.file };
      if (h.num) s.number = h.num;
      return s;
    }),
    references: entries.map((e) => {
      const f = e.fields || {},
        r = { key: e.key };
      const title = plain(f.title || f.booktitle || '').trim(),
        author = plain(f.author || f.editor || '').trim(),
        year = (/\d{4}/.exec(f.year || f.date || '') || [])[0];
      if (title) r.title = title;
      if (author) r.author = author;
      if (year) r.year = year;
      return r;
    }),
  };
}
