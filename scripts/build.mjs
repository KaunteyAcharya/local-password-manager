import { build } from 'esbuild';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readTree, sha, treeHash, zip } from './lib.mjs';

const json = f => JSON.parse(readFileSync(f, 'utf8'));
const { version } = json('package.json');
const testing = process.argv.includes('--e2e');
const targets = testing ? ['e2e'] : ['chrome', 'edge', 'firefox'];
const page = (name, cls, extra = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>LocalVault</title><link rel="stylesheet" href="style.css"></head><body class="${cls}"><div id="app"></div>${extra}<script src="${name}.js"></script></body></html>\n`;

const { outputFiles } = await build({
  entryPoints: { background: 'src/background/index.ts', offscreen: 'src/background/offscreen.ts', content: 'src/content/index.ts', popup: 'src/ui/popup.tsx', dashboard: 'src/ui/dashboard.tsx' },
  alias: { preact: './vendor/preact/preact.module.js', 'preact/hooks': './vendor/preact/hooks/hooks.module.js' },
  bundle: true, format: 'iife', target: 'es2022', charset: 'ascii', minify: false, legalComments: 'inline', write: false, outdir: 'out', jsx: 'transform', jsxFactory: 'h', jsxFragment: 'Fragment', logLevel: 'warning',
});
const shared = Object.fromEntries(outputFiles.map(f => [f.path.replaceAll('\\', '/').split('/').pop(), Buffer.from(f.contents)]));
for (const s of [16, 32, 48, 128]) shared[`icons/${s}.png`] = readFileSync(`assets/icons/${s}.png`);
for (const f of readdirSync('assets/stickers')) shared['stickers/' + f] = readFileSync('assets/stickers/' + f);
shared['style.css'] = readFileSync('src/ui/style.css');
shared['popup.html'] = Buffer.from(page('popup', 'popup'));
shared['dashboard.html'] = Buffer.from(page('dashboard', 'dashboard', '<script src="build-info.js"></script>'));
shared['LICENSE'] = readFileSync('LICENSE');
shared['THIRD_PARTY.txt'] = Buffer.from(['argon2/LICENSE', 'zxcvbn/LICENSE.txt', 'tldts/LICENSE', 'preact/LICENSE'].map(f => `== ${f}\n${readFileSync(`vendor/${f}`, 'utf8')}`).join('\n'));

if (!testing) rmSync('dist', { recursive: true, force: true });
const sums = [];
for (const t of targets) {
  const files = { ...shared }, ff = t === 'firefox';
  if (ff) delete files['offscreen.js'];
  else files['offscreen.html'] = Buffer.from('<!doctype html><meta charset="utf-8"><title>LocalVault</title><script src="offscreen.js"></script>\n');
  const m = { ...json('manifest/base.json'), version, ...json(`manifest/${ff ? 'firefox' : 'chromium'}.json`) };
  if (testing) { m.host_permissions = m.optional_host_permissions; delete m.optional_host_permissions; }
  files['manifest.json'] = Buffer.from(JSON.stringify(m, null, 2) + '\n');
  const hash = treeHash(files);
  files['build-info.js'] = Buffer.from(`window.LOCALVAULT_BUILD = { target: "${t}", hash: "${hash}" };\n`);
  const dir = testing ? '.test/e2e' : `dist/${t}`;
  rmSync(dir, { recursive: true, force: true });
  for (const [f, data] of Object.entries(files)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), data); }
  if (treeHash(readTree(dir)) !== hash) throw new Error('Written files do not match');
  if (testing) continue;
  const name = `localvault-${version}-${t}.zip`, z = zip(files);
  writeFileSync(`dist/${name}`, z);
  sums.push(`${sha(z)}  ${name}\n`);
  console.log(t.padEnd(8), 'build hash', hash);
}
if (!testing) writeFileSync('dist/SHA256SUMS', sums.join(''));
