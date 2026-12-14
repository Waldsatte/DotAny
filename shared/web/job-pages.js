// What a job asks for, read without a window: the pages it names and the format it saves in (job.js uses these).

/** The pages a job asked for, as numbers from 1 to count, each once, in the order asked; every page when it named
 *  none. `asked` is what the command was given: a list of numbers, or text like `1-3,7,10-` (`10-` runs to the end). */
export function pagesOf(asked, count) {
  const all = Array.from({ length: count }, (_, i) => i + 1);
  if (typeof asked === 'string') {
    const out = [];
    for (const part of asked.split(',')) {
      const m = /^\s*(\d+)\s*(?:-\s*(\d*)\s*)?$/.exec(part);
      if (!m) continue;
      const from = Number(m[1]);
      const to = m[2] === undefined ? from : m[2] === '' ? count : Number(m[2]);
      for (let n = from; n <= Math.min(to, count); n++) if (n >= 1 && !out.includes(n)) out.push(n);
    }
    return out;
  }
  if (!Array.isArray(asked) || !asked.length) return all;
  return asked.filter((n) => Number.isInteger(n) && n >= 1 && n <= count);
}

/** The format a save job names, among the tool's own: `keys` are the format keys Save As offers for the file
 *  (`formatsFor(doc)`, or every key of `table`), `table` the tool's formats (`{ key: { ext, label } }`). Matched by key
 *  or by extension, with or without its dot; answers the key, or undefined. */
export function formatOf(keys, table, name) {
  const plain = (s) =>
    String(s || '')
      .toLowerCase()
      .replace(/^\./, '');
  const want = plain(name);
  if (!want) return undefined;
  return (keys || []).find((k) => plain(k) === want || plain(table?.[k]?.ext) === want);
}
