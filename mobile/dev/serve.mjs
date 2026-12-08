// Serves the phone app's pages to a desktop browser while they are being worked on: mobile/src at /, and sample files at
// /dev/samples. Open http://localhost:1450/view/pdf.html?p=/dev/samples/pdf/some.pdf to see a page with a file in it.
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { dirname, join, normalize, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, '..', 'src');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.ttf': 'font/ttf', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.pdf': 'application/pdf', '.mp4': 'video/mp4', '.mp3': 'audio/mpeg', '.wasm': 'application/wasm' };
const port = Number(process.argv[2]) || 1450;
createServer((req, res) => {
  let p;
  try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.statusCode = 400; return res.end('bad path'); }
  const base = p.startsWith('/dev/') ? join(here, '..') : src;
  let f = normalize(join(base, p));
  if (existsSync(f) && statSync(f).isDirectory()) f = join(f, 'index.html');
  // inside the served folder itself, not merely a sibling whose name starts the same way
  if (!(f === base || f.startsWith(base + sep)) || !existsSync(f)) { res.statusCode = 404; return res.end('not found'); }
  res.setHeader('content-type', TYPES[extname(f).toLowerCase()] || 'application/octet-stream');
  res.setHeader('cache-control', 'no-store');
  res.setHeader('accept-ranges', 'bytes');
  const body = readFileSync(f);
  // ranges, as the app's own file protocol serves them, so films and songs can seek
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
  if (m) {
    const start = m[1] ? Number(m[1]) : Math.max(0, body.length - Number(m[2]));
    const end = m[1] && m[2] ? Math.min(Number(m[2]), body.length - 1) : body.length - 1;
    res.statusCode = 206;
    res.setHeader('content-range', `bytes ${start}-${end}/${body.length}`);
    return res.end(body.subarray(start, end + 1));
  }
  res.end(body);
}).listen(port, 'localhost', () => console.log(`http://localhost:${port}/`));
