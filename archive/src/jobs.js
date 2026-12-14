// Where Extract puts what it writes, and what the `dotany` command's jobs on an archive work out without a window
// (main.js's cfg.job runs them): which entries a job names, the folder an extraction makes, the format and name a
// compress job writes, and what an extraction answers. Nothing here reads the archive or touches the disk.

const ARCHIVE_EXT =
  /\.(tar\.(gz|bz2|xz|zst)|tgz|tbz2?|txz|tzst|zip|7z|tar|gz|bz2|xz|zst|rar|lzh|lha|cpio|ar|deb|rpm)$/i;
const bare = (p) => p.replace(/\/$/, '');

/** The archive's name without its archive extension: the folder Extract makes for it ("photos.tar.gz" → "photos"). */
export const stemOf = (fileName) => String(fileName || '').replace(ARCHIVE_EXT, '');

/** One file, compressed (.gz, .xz ...): it comes out as itself, not in a folder of its own name, as gunzip does. */
export const single = (kind) => /^(gz|bz2|xz|zst)$/.test(kind || '');

/** The one folder everything in the archive sits in, or null: such an archive isn't wrapped in another folder. */
export function oneTop(nodes) {
  const tops = new Set(nodes.map((n) => n.path.split('/')[0]));
  return tops.size === 1 && nodes.some((n) => n.dir && !bare(n.path).includes('/')) ? [...tops][0] : null;
}

/** Of a list's locked files, the one a password is tried on: an empty file decrypts to nothing and proves nothing, so
 *  the smallest one with something in it. */
export function probeOf(locked) {
  return locked.filter((n) => n.size > 0).sort((x, y) => x.size - y.size)[0] || locked[0];
}

/** The entries a job names (paths inside the archive, a folder with or without its slash), each with everything inside
 *  it; every entry when it names none. `missing`: the names that match nothing. */
export function chosen(nodes, asked) {
  if (!Array.isArray(asked) || !asked.length) return { list: nodes.slice(), missing: [] };
  const want = asked.map((p) =>
    bare(
      String(p)
        .replace(/\\/g, '/')
        .replace(/^(\.?\/)+/, '')
    )
  );
  const hit = (n, a) => a && (bare(n.path) === a || n.path.startsWith(a + '/'));
  return {
    list: nodes.filter((n) => want.some((a) => hit(n, a))),
    missing: asked.filter((_, k) => !nodes.some((n) => hit(n, want[k]))),
  };
}

/** Where Extract puts `list` (entries of `nodes`, the whole archive): a new folder named after the archive
 *  (`fallback` when the name is only an extension); an archive whose everything sits in one folder comes out as that
 *  folder, and one compressed file as itself. Answers { folder, items }: `folder` the new folder's name, or null for
 *  none; `items` the entries named from inside it. The folder is made by the extraction, so its full path comes back
 *  from it, made free and safe as every name it writes. */
export function extractPlan(nodes, list, { kind, fileName, fallback }) {
  if (single(kind)) return { folder: null, items: list };
  const top = oneTop(nodes);
  if (top != null)
    return {
      folder: top,
      items: list.filter((n) => bare(n.path) !== top).map((n) => ({ ...n, path: n.path.slice(top.length + 1) })),
    };
  return { folder: stemOf(fileName).trim() || fallback, items: list };
}

/** What an extraction (`extract_to`) comes to for a job: { why, detail } when it failed, or the answer { folder, files }
 *  with `damaged` (files whose data was broken) and `skipped` (unsafe names, files the password doesn't open) when
 *  there were any. Nothing written for want of a password is a password failure, nothing written for broken data a
 *  damaged file. */
export function extractAnswer(r) {
  if (!r || r.status === 'cancelled') return { why: 'failed', detail: 'cancelled' };
  if (r.status === 'failed') return { why: 'failed', detail: [r.kind, r.detail].filter(Boolean).join(': ') };
  const damaged = (r.bad || []).length,
    locked = r.locked || 0,
    skipped = (r.skipped || 0) + locked;
  if (!r.files && locked) return { why: 'password', detail: `${locked} locked` };
  if (!r.files && damaged) return { why: 'damaged', detail: r.bad.slice(0, 5).join(', ') };
  return { folder: r.target, files: r.files || 0, ...(damaged ? { damaged } : {}), ...(skipped ? { skipped } : {}) };
}

/** The format a compress job names among the ones Archive writes (`formats`, main.js's FORMATS): by its key or its
 *  extension, with or without the dot ("zip", ".7z", "tar.gz"). Null for any other. */
export function packFormat(formats, name) {
  const want = String(name || '')
    .toLowerCase()
    .replace(/^\./, '');
  if (!want) return null;
  return Object.keys(formats).find((k) => k === want || formats[k].ext.slice(1) === want) || null;
}

/** The name a compress job writes: the one it gives, or else the first item's (`stat_paths`' first: { rel, dir }; a
 *  file's without its extension) with the format's extension, as a new archive made of one item is named. Null for a
 *  name that is a path, or none at all. */
export function packName(name, first, ext) {
  let n = String(name ?? '').trim();
  if (!n && first?.rel) {
    const dot = first.rel.lastIndexOf('.');
    n = (first.dir || dot <= 0 ? first.rel : first.rel.slice(0, dot)) + ext;
  }
  return n && !/[\\/]/.test(n) && n !== '.' && n !== '..' ? n : null;
}
