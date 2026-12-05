// Small pure helpers for the list's names and the preview's text, kept apart from main.js so they can be tested without
// a window.

// A path without its trailing slash: "a/b/" (a folder) and "a/b" (a file) are the same name in one folder. An archive
// that holds both can't be extracted (the file and the folder would need the same place on disk), so they clash.
export const bare = (p) => p.replace(/\/$/, '');

// Is the name `path` already used in `nodes`, by a file or a folder? `except` are paths that are moving away and don't
// count.
export function taken(nodes, path, except = null) {
  const b = bare(path);
  return nodes.some((n) => bare(n.path) === b && !(except && except.has(n.path)));
}

// `bytes` cut short at `limit`: without the last character, when the cut fell inside it. UTF-8 marks every byte of a
// character after the first with 10xxxxxx, and the first says how many follow, so at most three bytes are looked at.
// Bytes that aren't UTF-8 at all are left alone, so a strict decode still finds them.
export function wholeUtf8(bytes, limit) {
  if (bytes.length < limit) return bytes;
  const end = bytes.length;
  for (let k = end - 1; k >= 0 && k >= end - 4; k--) {
    const c = bytes[k];
    if ((c & 0xc0) === 0x80) continue;
    const need = c >= 0xf0 ? 4 : c >= 0xe0 ? 3 : c >= 0xc0 ? 2 : 1;
    return end - k < need ? bytes.subarray(0, k) : bytes;
  }
  return bytes;
}
