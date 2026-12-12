// Builds the page into dist/ with the family's build: shared/scripts/build.mjs. Only what is this tool's own is here:
// - PDF.js's worker beside the page, with HTJ2K turned off in it (src/jpx-guard.js), and PDF.js's character maps and
//   standard fonts, which it reads when a PDF doesn't carry its own;
// - the code view's font, JetBrains Mono;
// - LaTeX.js's sheet for the pages it sets where the engine isn't there (dist/latex/pages.css, read inside the pages'
//   shadow root), and the faces that sheet and KaTeX use, added to styles.css: a font face only counts in the document,
//   not inside a shadow root. KaTeX's own rules go there too, for the formula set beside the caret.
import { buildTool, fromTool } from '../../shared/scripts/build.mjs';
import { appendFileSync, copyFileSync, cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const pdfjs = join(root, 'node_modules/pdfjs-dist');
const latexjs = join(root, 'node_modules/latex.js/dist');
const text = (p) => readFileSync(p, 'utf8');

// KaTeX is built into LaTeX.js, which carries no copy of its licence
const KATEX_MIT = `The MIT License (MIT)

Copyright (c) 2013-2020 Khan Academy and other contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`;

// LICENSE.TL asks that changed files be said so plainly; these are the same changes Tectonic's own package bundles make
const TEXLIVE_CHANGES = `The LaTeX packages are TeX Live 2025 (the 2025-03-08 release), packed for Tectonic. The TeX Live
distribution is the joint work of the TeX user groups around the world: https://tug.org/texlive/

Changed from TeX Live 2025, as in Tectonic's own package bundles:
- latex.ltx (both latex and latex-dev) and listings.sty: a missing file stops with an error instead of waiting for
  input at a terminal, which Tectonic does not have.
- fontawesome.sty and fithesis-mu-base.sty: their fonts are found by file name.
- the bundle's index: slashes in paths, and lower-case names added for fonts. No other file's content is changed.

Problems with these files are ours to answer, not TeX Live's. Each package's own licence, in its files, says how it may
be used; TeX Live's conditions follow.`;

await buildTool({
  root,
  name: 'DotAny Academic',
  // the recent-files rows' icon, and the format bar's Lucide drawings (the rest are in src/own-icons.js)
  icons: { file: 'file-text', quote: 'quote', link: 'link-2', note: 'asterisk', refs: 'book-marked' },
  // what ships beside the code with no package of its own to carry its licence
  notices: {
    before: [
      // the engines in engines/ beside the program, and the TeX Live packages they read
      {
        title: 'Tectonic 0.17.0 (the LaTeX engine, in engines/)',
        text: text(join(root, 'scripts/Tectonic-LICENSE.txt')),
      },
      {
        title: 'Typst 0.15.1 (the Typst engine, in engines/), with its NOTICE',
        text: text(join(root, 'scripts/Typst-LICENSE.txt')) + '\n\n' + text(join(root, 'scripts/Typst-NOTICE.txt')),
      },
      {
        title: 'biber 2.20 (bibliographies for biblatex, in engines/)',
        text: text(join(root, 'scripts/biber-LICENSE.txt')),
      },
      {
        title:
          'TeX Live 2025 (the LaTeX packages: those installed with the program, and the rest fetched from tex.dotany.app as needed)',
        text: TEXLIVE_CHANGES + '\n\n' + text(join(root, 'scripts/TeXLive-LICENSE.TL.txt')),
      },
      {
        title: "OpenJPEG 2.5 (inside PDF.js's worker, for JPEG 2000 pictures; HTJ2K turned off)",
        text: text(join(root, 'scripts/OpenJPEG-LICENSE.txt')),
      },
      { title: 'PDF.js standard fonts: Foxit (from PDFium)', text: text(join(pdfjs, 'standard_fonts/LICENSE_FOXIT')) },
      { title: 'PDF.js standard fonts: Liberation', text: text(join(pdfjs, 'standard_fonts/LICENSE_LIBERATION')) },
      { title: 'KaTeX (inside LaTeX.js, and its fonts)', text: KATEX_MIT },
      { title: 'Computer Modern Unicode (with LaTeX.js)', text: text(join(latexjs, 'fonts/OFL.txt')) },
      { title: 'JetBrains Mono', text: text(join(root, 'fonts/OFL-JetBrainsMono.txt')) },
    ],
  },
});

// the worker: PDF.js's own, with the guard put in front of the JPEG 2000 decoder
const ANCHOR = 'static decode(data, decoderOptions) {';
let worker = text(join(pdfjs, 'build/pdf.worker.mjs'));
const at = worker.indexOf(ANCHOR);
if (at < 0 || worker.indexOf(ANCHOR, at + 1) >= 0)
  throw new Error('PDF.js changed: JpxImage.decode not found once in the worker');
const guard = text(join(root, 'src/jpx-guard.js')).replace('export function isHtj2k(', 'function dotanyIsHtj2k(');
if (!guard.includes('function dotanyIsHtj2k(')) throw new Error('src/jpx-guard.js changed: isHtj2k not found');
worker =
  worker.slice(0, at)
  + ANCHOR
  + '\n    if (dotanyIsHtj2k(data)) throw new JpxError("HTJ2K (JPEG 2000 Part 15) is turned off");'
  + worker.slice(at + ANCHOR.length);
worker = guard + '\n' + worker;
const { build } = await fromTool(root, 'esbuild');
const out = await build({
  stdin: { contents: worker, loader: 'js', resolveDir: join(pdfjs, 'build') },
  bundle: true,
  format: 'esm',
  minify: true,
  target: 'es2022',
  write: false,
  legalComments: 'none',
  charset: 'utf8',
});
writeFileSync(join(dist, 'pdf.worker.js'), out.outputFiles[0].text);
cpSync(join(pdfjs, 'cmaps'), join(dist, 'cmaps'), { recursive: true });
cpSync(join(pdfjs, 'standard_fonts'), join(dist, 'standard_fonts'), { recursive: true });

// the code view's font
copyFileSync(join(root, 'fonts/JetBrainsMono-wght.ttf'), join(dist, 'fonts/JetBrainsMono-wght.ttf'));

// LaTeX.js's faces and KaTeX's, as files beside the page
mkdirSync(join(dist, 'latex/fonts'), { recursive: true });
const SERIF = [
  ['cmunrm', 'normal', 'normal'],
  ['cmunbx', 'bold', 'normal'],
  ['cmunti', 'normal', 'italic'],
  ['cmunbi', 'bold', 'italic'],
];
for (const [f] of SERIF) copyFileSync(join(latexjs, `fonts/Serif/${f}.woff`), join(dist, `latex/fonts/${f}.woff`));
const serif = SERIF.map(
  ([f, w, s]) =>
    `@font-face { font-family: "Computer Modern Serif"; src: url("latex/fonts/${f}.woff") format("woff"); font-weight: ${w}; font-style: ${s}; }`
).join('\n');
const katexFaces = text(join(latexjs, 'fonts/katex.css')).replace(/url\("([^"]+\.woff2)"\)/g, (_, f) => {
  copyFileSync(join(latexjs, 'fonts', f), join(dist, 'latex/fonts', f));
  return `url("latex/fonts/${f}")`;
});
const katexRules = text(join(latexjs, 'css/katex.css')).replace(/@import[^;]*;/g, '');
appendFileSync(
  join(dist, 'styles.css'),
  `\n\n/* LaTeX.js's and KaTeX's faces, and KaTeX's rules for the formula beside the caret */\n${serif}\n${katexFaces}\n${katexRules}\n`
);
// its rules for the browser window are for the sheet here
const pages = [text(join(latexjs, 'css/base.css')), text(join(latexjs, 'css/article.css')), katexRules]
  .join('\n')
  .replace(/@import[^;]*;/g, '')
  .replace(/\bbody, \.page\b/g, '.page')
  .replace(/\bhtml, \.page\b/g, '.pg');
writeFileSync(join(dist, 'latex/pages.css'), pages);
console.log('pdf.worker.js', Math.round(out.outputFiles[0].text.length / 1024) + 'KB');
