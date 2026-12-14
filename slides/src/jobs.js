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
