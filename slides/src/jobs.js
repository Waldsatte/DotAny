// What the `dotany` command's jobs on a presentation work out without a window (main.js's cfg.job runs them): a
// slide's words (paint.js's slideWords) as Markdown, and the save card's choices from a job's options. Nothing here reads
// the file or draws.

const oneLine = (t) =>
  String(t || '')
    .replace(/\s+/g, ' ')
    .trim();
const cell = (t) =>
  String(t || '')
    .trim()
    .replace(/\|/g, '\\|')
    .replace(/\s*\n\s*/g, '<br>');

function table(rows) {
  const w = Math.max(...rows.map((r) => r.length));
  const line = (r) => '| ' + Array.from({ length: w }, (_, i) => cell(r[i])).join(' | ') + ' |';
  return [line(rows[0]), '|' + ' --- |'.repeat(w), ...rows.slice(1).map(line)].join('\n');
}

/** A slide as Markdown: its title as `###`, each other text's paragraphs (a bulleted or numbered one as a list item,
 *  nested by its level), each table as a Markdown table (first row as the head), in the slide's order; then the
 *  speaker notes under a line `Notes:`. `items` as paint.js's slideWords gives them. */
export function slideMarkdown(items, notes = '') {
  const blocks = [];
  for (const it of items || []) {
    if (it.kind === 'title') {
      if (oneLine(it.text)) blocks.push('### ' + oneLine(it.text));
    } else if (it.kind === 'table') {
      if (it.rows && it.rows.length) blocks.push(table(it.rows));
    } else {
      // a list runs while its items follow one another; a level deeper than the one before goes one step in, as
      // Markdown nests, three spaces a step (enough under both "- " and "1. ")
      let list = [],
        depth = -1;
      const end = () => {
        if (list.length) blocks.push(list.join('\n'));
        list = [];
        depth = -1;
      };
      for (const p of it.paras || []) {
        const text = p.bullet ? oneLine(p.text) : String(p.text || '').trim();
        if (!text) {
          end();
          continue;
        }
        if (!p.bullet) {
          end();
          blocks.push(text);
          continue;
        }
        depth = Math.min(Math.max(0, p.lvl | 0), depth + 1);
        const n = /^(\d+)[.)]$/.exec(p.bullet);
        list.push('   '.repeat(depth) + (n ? n[1] + '. ' : '- ') + text);
      }
      end();
    }
  }
  const said = String(notes || '').trim();
  if (said) blocks.push('Notes:\n' + said);
  return blocks.join('\n\n');
}

/** The save card's choices from a save job's options ({ size: 'same' | 'small' | 'least', hidden: bool, width: 1280 |
 *  1920 | 3840 }), each left as the card starts it when not given or not one of those. */
export function cardChoices(options) {
  const o = options && typeof options === 'object' ? options : {};
  return {
    size: ['same', 'small', 'least'].includes(o.size) ? o.size : 'same',
    hidden: o.hidden === true,
    width: ['1280', '1920', '3840'].includes(String(o.width)) ? String(o.width) : '1920',
  };
}

/** An edit job's arguments, checked: `{ name, replace: [{ find, put }], notes: [{ slide, text }] }`, line ends as
 *  `\n`, or `{ bad }`, one sentence saying what is wrong. `with` may be empty or left out (the words are taken away). */
export function editPlan(args) {
  const a = args && typeof args === 'object' ? args : {};
  if (typeof a.name !== 'string' || !a.name.trim()) return { bad: 'The edit needs the name of the file to write.' };
  const lines = (t) => t.replace(/\r\n?/g, '\n');
  const replace = [],
    notes = [];
  if (a.replace != null) {
    if (!Array.isArray(a.replace)) return { bad: 'replace must be a list of { find, with } pairs.' };
    for (const r of a.replace) {
      if (!r || typeof r.find !== 'string' || !r.find)
        return { bad: 'Each replacement needs a find text that is not empty.' };
      if (r.with != null && typeof r.with !== 'string') return { bad: "Each replacement's with must be text." };
      replace.push({ find: lines(r.find), put: lines(r.with || '') });
    }
  }
  if (a.notes != null) {
    if (!Array.isArray(a.notes)) return { bad: 'notes must be a list of { slide, text } entries.' };
    for (const n of a.notes) {
      const slide = n && typeof n.slide === 'string' && /^\d+$/.test(n.slide) ? +n.slide : n && n.slide;
      if (!Number.isInteger(slide) || slide < 1)
        return { bad: 'Each notes entry needs a slide number, counted from 1.' };
      if (typeof n.text !== 'string') return { bad: 'Each notes entry needs its text.' };
      notes.push({ slide, text: lines(n.text) });
    }
  }
  return { name: a.name, replace, notes };
}

/** `find` replaced by `put` in one paragraph, given as the words of its runs in order (`null` for what a match can't
 *  run across: a line break, a field). A match may run over several runs; its new words go into the run it starts in,
 *  so they take that run's look, and the rest of the matched words come out of the runs they were in. Matches are
 *  found left to right and don't overlap. Answers the runs' new words and how many matches there were. */
export function replacePieces(pieces, find, put) {
  const out = pieces.slice();
  let count = 0;
  if (!find) return { pieces: out, count };
  for (let a = 0; a < out.length;) {
    if (out[a] == null) {
      a++;
      continue;
    }
    let b = a;
    while (b < out.length && out[b] != null) b++;
    // a stretch of runs with nothing between them: each character knows the run it belongs to
    const whole = out.slice(a, b).join(''),
      owner = [];
    for (let k = a; k < b; k++) for (let c = 0; c < out[k].length; c++) owner.push(k);
    let at = whole.indexOf(find);
    if (at >= 0) {
      const fresh = out.slice(a, b).map(() => '');
      let pos = 0;
      while (at >= 0) {
        for (let c = pos; c < at; c++) fresh[owner[c] - a] += whole[c];
        fresh[owner[at] - a] += put;
        count++;
        pos = at + find.length;
        at = whole.indexOf(find, pos);
      }
      for (let c = pos; c < whole.length; c++) fresh[owner[c] - a] += whole[c];
      for (let k = a; k < b; k++) out[k] = fresh[k - a];
    }
    a = b;
  }
  return { pieces: out, count };
}
