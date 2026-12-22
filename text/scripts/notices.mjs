// Generates the licence notices from what is really in the program: the Rust crates compiled for Windows and for the Mac,
// and the JavaScript packages esbuild actually bundles. Licence texts come from each package's own files; identical
// texts are printed once. Writes src/notices.generated.js, which the licence page loads when it is opened and reads for
// its own system (shared/scripts/notice-parts.mjs). Run by scripts/build.mjs.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { byName, either, licenceParts, noticesModule, on, rustPackages } from '../../shared/scripts/notice-parts.mjs';
import { mplSources, ownLicence } from '../../shared/scripts/own-licence.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const LICENCE_FILE = /^(licen[sc]e|copying|notice|copyright|unlicense|authors)/i;
// crates published without their licence file; the text is kept from each one's upstream:
// github.com/dropbox/rust-alloc-no-stdlib LICENSE, github.com/wravery/webview2-rs LICENSE, mozilla.org/MPL/2.0 (selectors, from servo/stylo)
const UPSTREAM = {
  'alloc-stdlib': 'alloc-stdlib.txt',
  selectors: 'selectors.txt',
  'webview2-com': 'webview2-com.txt',
  'webview2-com-macros': 'webview2-com.txt',
  'webview2-com-sys': 'webview2-com.txt',
};

function licenceFiles(dir, license) {
  if (!existsSync(dir)) return [];
  const all = readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && LICENCE_FILE.test(e.name))
    .map((e) => e.name)
    .sort(byName);
  // with a choice of licences, MIT is enough to carry; a NOTICE file always travels
  const either = /\bOR\b|\//.test(license || '') && !/\bAND\b/.test(license || '');
  const picked =
    either && /MIT/.test(license) && all.some((n) => /mit/i.test(n)) ? all.filter((n) => /mit|notice/i.test(n)) : all;
  return picked.filter((n) => !/^authors/i.test(n) || !picked.some((m) => /^licen/i.test(m)));
}

export async function generate() {
  const packages = [];
  const target = join(root, 'src/notices.generated.js');
  // the bundle below imports this file, so it has to exist the first time
  if (!existsSync(target)) writeFileSync(target, 'export const noticesFor = () => ""; export const NOTICE_COUNT = 0;');

  // ---------- Rust: the crates compiled in, for each system (our own crates are left out) ----------
  packages.push(...rustPackages(join(root, 'src-tauri')));

  // ---------- JavaScript: only what ends up in the bundle ----------
  const { bundleOptions } = await import('../../shared/scripts/build.mjs');
  const bundle = await build({
    entryPoints: [join(root, 'src/main.js')],
    bundle: true,
    splitting: true,
    format: 'esm',
    write: false,
    outdir: join(root, 'dist'),
    metafile: true,
    logLevel: 'silent',
    ...bundleOptions(root),
  });
  const jsNames = new Set();
  for (const input of Object.keys(bundle.metafile.inputs)) {
    const m = input.match(/node_modules\/((?:@[^/]+\/)?[^/]+)\//);
    if (m) jsNames.add(m[1]);
  }
  for (const name of jsNames) {
    const dir = join(root, 'node_modules', name),
      pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    packages.push({
      kind: 'js',
      name,
      version: pkg.version,
      license: pkg.license || 'unknown',
      dir,
      authors: typeof pkg.author === 'string' ? pkg.author : (pkg.author && pkg.author.name) || '',
    });
  }
  packages.sort((a, b) => (a.kind + a.name).localeCompare(b.kind + b.name));

  // ---------- the page, as parts for every system or for one ----------
  const clean = (t) => t.replace(/\r\n/g, '\n').trim();
  const filesOf = (p) => {
    const found = licenceFiles(p.dir, p.license).map((f) => join(p.dir, f));
    return found.length || !UPSTREAM[p.name] ? found : [join(root, 'scripts/upstream-licences', UPSTREAM[p.name])];
  };
  const textsOf = (p) => filesOf(p).map((f) => clean(readFileSync(f, 'utf8')));
  const noText = packages.filter((p) => !filesOf(p).length);
  const line = '-'.repeat(80);
  // the family's fonts' licence from the one shared copy; JetBrains Mono and Unscii are Text's own
  const fonts = [
    join(root, '../shared/fonts/OFL-StackSans.txt'),
    join(root, 'fonts/OFL-JetBrainsMono.txt'),
    join(root, '../shared/fonts/OFL-NotoSansJP.txt'),
    join(root, '../shared/fonts/OFL-Pretendard.txt'),
    join(root, '../shared/fonts/OFL-Onest.txt'),
  ].map((f) => clean(readFileSync(f, 'utf8')));
  const parts = [
    { text: `${line}\nStack Sans\n\n${fonts[0]}` },
    { text: `${line}\nJetBrains Mono\n\n${fonts[1]}` },
    { text: `${line}\nNoto Sans JP (cut to common kanji, as Noto Sans JP DotAny)\n\n${fonts[2]}` },
    { text: `${line}\nPretendard\n\n${fonts[3]}` },
    { text: `${line}\nOnest (cut to Cyrillic, as Onest DotAny)\n\n${fonts[4]}` },
    {
      text: `${line}\nUnscii 16 (DOS text art)\n\n${clean(readFileSync(join(root, 'fonts/Unscii-PUBLIC-DOMAIN.txt'), 'utf8'))}`,
    },
    // Text's icons are copied from lucide-static into src/icons.js and src/code-icons.js
    {
      text: `${line}\nLucide icons (ISC; some drawn from Feather, MIT)\n\n${clean(readFileSync(join(root, '../shared/upstream-licences/lucide-static-LICENSE.txt'), 'utf8'))}`,
    },
    ...either((system) => {
      const mine = on(packages, system);
      return (
        `${line}\nEvery library in this program (${mine.length}):\n\n`
        + mine.map((p) => `${p.name} ${p.version}  ${p.license}`).join('\n')
      );
    }),
    ...either((system) => mplSources(on(packages, system)).join('\n\n')),
    ...licenceParts(packages, textsOf, line),
    ...either((system) => {
      const mine = on(noText, system);
      return mine.length
        ? `${line}\nNo licence file in the package; licensed as stated above, by its authors:\n\n`
            + mine.map((p) => `${p.name} ${p.version}  ${p.license}  ${p.authors}`).join('\n')
        : '';
    }),
  ];

  const count = (re) => packages.filter((p) => re.test(p.license)).length;
  const summary = {
    total: packages.length,
    rust: packages.filter((p) => p.kind === 'rust').length,
    js: packages.filter((p) => p.kind === 'js').length,
    windowsOnly: packages.filter((p) => p.on === 'windows').length,
    macOnly: packages.filter((p) => p.on === 'mac').length,
    withoutText: noText.map((p) => `${p.name} (${p.license})`),
    mpl: packages.filter((p) => /MPL/.test(p.license)).map((p) => `${p.name} ${p.version}`),
    copyleft: packages.filter((p) => /GPL/.test(p.license) && !/\bOR\b/.test(p.license)).map((p) => p.name),
    unknown: count(/unknown/),
  };
  const own = ownLicence({ root, name: 'DotAny Text' });
  summary.own = own.licence;
  const content = noticesModule({ by: 'scripts/notices.mjs', own, parts, packages });
  if (!existsSync(target) || readFileSync(target, 'utf8') !== content) writeFileSync(target, content);
  return { ...summary, kb: Math.round(content.length / 1024) };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1].replace(/\//g, '\\'))
  console.log(JSON.stringify(await generate(), null, 1));
