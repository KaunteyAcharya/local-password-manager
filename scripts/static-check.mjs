import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { readTree, sha, walk } from './lib.mjs';

const problems = [];
const CODE = [
  [/\bfetch\s*\(|\[\s*['"]fetch['"]\s*\]/, 'fetch'], [/XMLHttpRequest/, 'XMLHttpRequest'], [/\bWebSocket\b|WebSocketStream|WebTransport/, 'WebSocket'], [/sendBeacon/, 'sendBeacon'],
  [/EventSource/, 'EventSource'], [/RTCPeerConnection/, 'WebRTC'], [/importScripts|\bimport\s*\(/, 'dynamic import'], [/\beval\s*\(|\bnew\s+Function\b|\bFunction\s*\(\s*['"]/, 'eval'],
  [/set(Timeout|Interval)\s*\(\s*['"`]/, 'string timer'], [/createElement\(\s*['"`](script|iframe|img|link|object|embed)/, 'loading element'], [/new\s+(Shared)?Worker\b|new\s+(Image|Audio)\b/, 'worker or media loader'],
  [/\.(inner|outer)HTML\s*=|insertAdjacentHTML|document\.write/, 'HTML injection'], [/connectNative|sendNativeMessage|onMessageExternal|onConnectExternal/, 'external messaging'], [/storage\.sync/, 'storage.sync'],
];
const URLS = [/^http:\/\/www\.w3\.org\//, /^https?:\/\/(www\.)?(npmjs\.com\/package\/hash-wasm)/];
// Exact, reviewed exceptions inside pinned vendor code.
const VENDOR_OK = [[/preact|\/(popup|dashboard)\.js$/, 'HTML injection']];

function scan(name, text, vendor) {
  for (const [re, what] of CODE) if (re.test(text) && !(vendor && VENDOR_OK.some(([f, w]) => f.test(name) && w === what))) problems.push(`${name}: ${what}`);
  for (const [u] of text.matchAll(/(?:https?|wss?):\/\/[a-z0-9][^\s'"`)<>\\]*/gi)) if (!URLS.some(r => r.test(u))) problems.push(`${name}: remote URL ${u}`);
}

for (const f of walk('src')) scan(`src/${f}`, readFileSync(`src/${f}`, 'utf8'), false);
for (const f of walk('vendor').filter(f => f.endsWith('.js'))) scan(`vendor/${f}`, readFileSync(`vendor/${f}`, 'utf8'), true);

const sums = walk('vendor').filter(f => f !== 'SHA256SUMS').map(f => `${sha(readFileSync(`vendor/${f}`))}  ${f}\n`).join('');
if (process.argv.includes('--update-vendor')) writeFileSync('vendor/SHA256SUMS', sums);
if (!existsSync('vendor/SHA256SUMS') || readFileSync('vendor/SHA256SUMS', 'utf8') !== sums) problems.push('vendor: contents differ from vendor/SHA256SUMS');

const allow = JSON.parse(readFileSync('manifest/allowlist.json', 'utf8'));
for (const t of ['chrome', 'edge', 'firefox']) {
  const tree = readTree(`dist/${t}`), m = JSON.parse(tree['manifest.json']);
  for (const [k, v] of Object.entries(allow[t === 'firefox' ? 'firefox' : 'chromium'])) if (!isDeepStrictEqual(m[k], v)) problems.push(`${t}: manifest ${k} differs from allowlist`);
  for (const k of Object.keys(m)) if (!allow.keys.includes(k)) problems.push(`${t}: manifest key ${k} is not allowed`);
  for (const f of Object.keys(tree)) {
    if (/\.(js|html|css)$/.test(f)) scan(`${t}/${f}`, tree[f].toString(), /^(popup|dashboard)\.js$/.test(f));
    if (f.endsWith('.html') && /<script(?![^>]*\ssrc="[a-z-]+\.js")[^>]*>/.test(tree[f].toString())) problems.push(`${t}/${f}: inline script`);
  }
}
// The capture script must stay free of vault code and must not write to pages.
const content = readFileSync('dist/chrome/content.js', 'utf8');
for (const re of [/indexedDB/, /crypto\.subtle/, /argon2/i, /storage\./]) if (re.test(content)) problems.push(`content.js contains ${re}`);
// The only thing the page script may draw is the key button: a closed shadow root holding plain elements.
for (const m of content.matchAll(/createElement(NS)?\(([^)]*)\)/g)) if (!/^\s*(["'](localvault-key|style|button|div)["']|["']http:\/\/www\.w3\.org\/2000\/svg["'],\s*["'](svg|path)["'])\s*$/.test(m[2])) problems.push(`content.js creates ${m[2]}`);
for (const m of content.matchAll(/attachShadow\(([^)]*)\)/g)) if (!/mode:\s*["']closed["']/.test(m[1])) problems.push('content.js opens a shadow root that the page can read');

// The phone viewer must never reach the network, and its CSP must say so.
const viewer = readFileSync('dist/LocalVault-Viewer.html', 'utf8');
for (const [re, what] of CODE.slice(0, 6)) if (re.test(viewer)) problems.push(`viewer: ${what}`);
for (const need of ["connect-src 'none'", "default-src 'none'", "form-action 'none'"]) if (!viewer.includes(need)) problems.push(`viewer CSP lacks ${need}`);
if (/\s(src|href)=["']https?:/i.test(viewer)) problems.push('viewer loads a remote resource');

if (problems.length) { console.error([...new Set(problems)].join('\n')); process.exit(1); }
console.log('Static checks passed');
