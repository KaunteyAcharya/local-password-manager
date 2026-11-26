// Proves the static gate fails when a forbidden API, URL or permission is introduced.
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';

const check = () => spawnSync(process.execPath, ['scripts/static-check.mjs'], { encoding: 'utf8' });
const bad = ['fetch("/x")', 'new XMLHttpRequest()', 'new WebSocket(u)', 'navigator.sendBeacon(u)', 'eval("1")', 'new Function("x")', 'import("./x")', 'const u = "https://evil.example/a"', 'new EventSource(u)', 'el.innerHTML = x'];
let failed = check().status !== 0 ? ['clean tree'] : [];
for (const b of bad) {
  writeFileSync('src/zz-probe.ts', b);
  try { if (check().status === 0) failed.push(b); } finally { rmSync('src/zz-probe.ts'); }
}
const mf = 'dist/chrome/manifest.json', orig = readFileSync(mf, 'utf8');
for (const edit of [m => m.permissions.push('cookies'), m => { m.host_permissions = ['<all_urls>']; }, m => { m.content_security_policy.extension_pages = m.content_security_policy.extension_pages.replace("connect-src 'none'", 'connect-src *'); }]) {
  const m = JSON.parse(orig);
  edit(m);
  writeFileSync(mf, JSON.stringify(m));
  try { if (check().status === 0) failed.push(String(edit)); } finally { writeFileSync(mf, orig); }
}
if (failed.length) { console.error('Gate did not behave for:', failed); process.exit(1); }
console.log('Static gate self-test passed');
