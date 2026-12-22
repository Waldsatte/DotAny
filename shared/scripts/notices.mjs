// Generates the licence notices from what is really in the program: the Rust crates compiled for Windows and for the Mac,
// and the JavaScript packages esbuild actually bundles. Licence texts come from each package's own files; identical
// texts are printed once. Writes the tool's src/notices.generated.js, which the licence page loads when it is opened and
// reads for its own system (notice-parts.mjs). Run by build.mjs.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { byName, either, licenceParts, noticesModule, on, rustPackages } from './notice-parts.mjs';
import { mplSources, ownLicence } from './own-licence.mjs';

const SHARED = join(dirname(fileURLToPath(import.meta.url)), '..');
const LICENCE_FILE = /^(licen[sc]e|copying|notice|copyright|unlicense|authors)/i;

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

/**
 * root: the tool's folder. name: its name, for its own licence at the top of the page (own-licence.mjs). before: notices
 * printed ahead of the fonts, each { title, text, on } (LAME's, libFLAC's: what a licence asks to be said about how it
 * ships; on, 'windows' or 'mac', for one system's build alone). fonts: more font licence files in shared/fonts beyond
 * Stack Sans's. entries: the page's other scripts beside src/main.js (build.mjs), whose libraries are counted too.
 */
export async function generate({ root, name, before = [], fonts = [], entries = [] }) {
  const packages = [];
  const target = join(root, 'src/notices.generated.js');
  // the bundle below imports this file, so it has to exist the first time
  if (!existsSync(target)) writeFileSync(target, 'export const noticesFor = () => ""; export const NOTICE_COUNT = 0;');

  // ---------- Rust: the crates compiled in, for each system (our own crates are left out) ----------
  packages.push(...rustPackages(join(root, 'src-tauri')));

  // ---------- JavaScript: only what ends up in the bundle ----------
  const { bundleOptions, fromTool } = await import('./build.mjs');
  const { build } = await fromTool(root, 'esbuild');
  const bundle = await build({
    entryPoints: [join(root, 'src/main.js'), ...entries.map((e) => join(root, e))],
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
  const line = '-'.repeat(80);
  const clean = (t) => t.replace(/\r\n/g, '\n').trim();
  const textsOf = (p) => licenceFiles(p.dir, p.license).map((f) => clean(readFileSync(join(p.dir, f), 'utf8')));
  const noText = packages.filter((p) => !licenceFiles(p.dir, p.license).length);
  const fontText = (f) => clean(readFileSync(join(SHARED, 'fonts', f), 'utf8'));
  const parts = [
    ...before.map((b) => ({ text: `${line}\n${b.title}\n\n${clean(b.text)}`, on: b.on })),
    { text: `${line}\nStack Sans\n\n${fontText('OFL-StackSans.txt')}` },
    // Japanese, Korean, Russian and Ukrainian are drawn with these; HarmonyOS Sans TC is under the HarmonyOS agreement shown above
    {
      text: `${line}\nNoto Sans JP (cut to common kanji, as Noto Sans JP DotAny)\n\n${fontText('OFL-NotoSansJP.txt')}`,
    },
    { text: `${line}\nPretendard\n\n${fontText('OFL-Pretendard.txt')}` },
    { text: `${line}\nOnest (cut to Cyrillic, as Onest DotAny)\n\n${fontText('OFL-Onest.txt')}` },
    ...fonts.map((f) => ({ text: `${line}\n${f.title}\n\n${fontText(f.file)}` })),
    // the icons are drawn into src/icons.js from lucide-static by build.mjs, not bundled by esbuild, so they are not in the list
    ...(existsSync(join(root, 'src/icons.js'))
      ? [
          {
            text: `${line}\nLucide icons (ISC; some drawn from Feather, MIT)\n\n${clean(readFileSync(join(SHARED, 'upstream-licences/lucide-static-LICENSE.txt'), 'utf8'))}`,
          },
        ]
      : []),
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
  const own = ownLicence({ root, name });
  summary.own = own.licence;
  const content = noticesModule({ by: 'shared/scripts/notices.mjs', own, parts, packages });
  if (!existsSync(target) || readFileSync(target, 'utf8') !== content) writeFileSync(target, content);
  return { ...summary, kb: Math.round(content.length / 1024) };
}
