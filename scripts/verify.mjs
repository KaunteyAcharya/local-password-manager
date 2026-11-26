import { readFileSync, statSync } from 'node:fs';
import { readTree, treeHash, unzipStored } from './lib.mjs';

const path = process.argv[2];
if (!path) { console.error('Usage: npm run verify -- <zip or unpacked folder>'); process.exit(2); }
const files = statSync(path).isDirectory() ? readTree(path) : unzipStored(readFileSync(path));
// Stores add their own signature files, and the Chrome Web Store adds update_url and key to the manifest.
for (const f of Object.keys(files)) if (/^(_metadata|META-INF)\//.test(f)) delete files[f];
const m = JSON.parse(files['manifest.json']);
if (m.update_url || m.key) { delete m.update_url; delete m.key; files['manifest.json'] = Buffer.from(JSON.stringify(m, null, 2) + '\n'); }
const got = treeHash(files), want = /hash: "([0-9a-f]+)"/.exec(files['build-info.js'])?.[1];
console.log('computed ', got, '\nembedded ', want);
process.exit(got === want ? 0 : 1);
