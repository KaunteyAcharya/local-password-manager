// Drives a real Chromium with the built extension in a throwaway profile. BROWSER overrides the executable.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import puppeteer from 'puppeteer-core';
import { build } from 'esbuild';

execFileSync(process.execPath, ['scripts/build.mjs', '--e2e'], { stdio: 'inherit' });
await build({ entryPoints: ['src/qr/transfer.ts'], outfile: '.test/transfer.mjs', bundle: true, format: 'esm', platform: 'neutral', logLevel: 'warning' });
const exe = process.env.BROWSER ?? ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);
const form = (inner, btn) => `<!doctype html><form onsubmit="event.preventDefault()">${inner}<button id=go>${btn}</button></form>`;
const PAGES = {
  '/signup': form('<input type=email name=email><input type=password id=p autocomplete=new-password><input type=password id=q autocomplete=new-password><input type=password autocomplete=new-password value=DECOY style="position:absolute;left:-9999px"><input type=text name=username value=DECOYUSER style="opacity:0">', 'Create account'),
  '/change': form('<input type=password id=c autocomplete=current-password><input type=password id=p autocomplete=new-password><input type=password id=q autocomplete=new-password>', 'Change password'),
  '/ig': '<!doctype html><h1>Get started</h1><div><label>Mobile number or email <input type=text autocomplete=off></label><label>Password <input type=password autocomplete=off id=p></label><input type=search aria-label=Username id=u><div role=button id=go tabindex=0>Submit</div></div>',
  '/login': form('<input type=email name=email><input type=password id=p autocomplete=current-password>', 'Sign in'),
};
const server = createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(PAGES[q.url.split('?')[0]] ?? ''); });
await new Promise(r => server.listen(0, r));
const site = `http://localhost:${server.address().port}`;
const browser = await puppeteer.launch({ executablePath: exe, headless: !process.env.HEADED, pipe: true, enableExtensions: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', ...(process.env.CI ? ['--no-sandbox'] : [])] });
const step = m => console.log('ok', m);
const sleep = ms => new Promise(r => setTimeout(r, ms));
try {
  const id = await browser.installExtension(resolve('.test/e2e'));
  const worker = await (await browser.waitForTarget(t => t.type() === 'service_worker' && t.url().includes(id))).worker();
  const base = `chrome-extension://${id}/`, shots = resolve('.test/shots');
  mkdirSync(shots, { recursive: true });
  const dash = await browser.newPage();
  const errors = [];
  dash.on('pageerror', e => errors.push(String(e)));
  dash.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await dash.setViewport({ width: 1100, height: 800 }); await dash.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
  await sleep(1000);
  await dash.goto(base + 'dashboard.html');
  await dash.bringToFront();
  const ask = (t, d = {}) => dash.evaluate((t, d) => chrome.runtime.sendMessage({ ...d, t }), t, d);
  const text = p => p.evaluate(() => document.body.innerText);
  const until = async (fn, what) => { for (let i = 0; i < 100; i++) { if (await fn()) return; await sleep(100); } throw new Error('Timed out: ' + what + '\n' + (await text(dash)).slice(0, 800)); };
  const button = (p, label) => p.locator(`::-p-xpath(//button[normalize-space(.)="${label}"])`).click();

  const PW = 'plum canyon orbit velvet';
  await dash.locator('#pw').fill(PW); await dash.locator('#pw2').fill(PW);
  await dash.screenshot({ path: `${shots}/setup.png` });
  await button(dash, 'Create vault');
  await dash.waitForSelector('#rk');
  const key = await dash.$eval('.recovery', e => e.textContent);
  await dash.screenshot({ path: `${shots}/recovery-key.png` });
  await dash.locator('#rk').fill('WRONGKEY'); await button(dash, 'I saved it');
  await until(async () => (await text(dash)).includes('do not match'), 'wrong confirmation rejected');
  await dash.locator('#rk').fill(key.replaceAll('-', '').slice(-8)); await button(dash, 'I saved it');
  await until(async () => (await text(dash)).includes('Entries'), 'dashboard');
  step('setup and recovery key confirmation');

  const page = await browser.newPage();
  const count = async () => (await ask('status')).ok.pending;
  const fill = async (path, values) => { await page.bringToFront(); await page.goto(site + path); for (const [s, v] of Object.entries(values)) await page.type(s, v); };
  await fill('/signup?token=abc', { '[name=email]': 'bob@example.com', '#p': 'first-Pass-1', '#q': 'first-Pass-1' });
  await page.evaluate(() => document.forms[0].dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  await sleep(500);
  assert.equal(await count(), 0); step('scripted submit ignored');
  await page.click('#go'); await until(async () => await count() === 1, 'capture');
  const [p] = (await ask('pending')).ok;
  assert.deepEqual([p.kind, p.email, p.password, p.username, p.url], ['signup', 'bob@example.com', 'first-Pass-1', '', site + '/signup']);
  step('real signup captured, decoys and query string left out');
  await page.goto(site + '/ig');
  await page.type('input[type=text]', 'ig@example.com'); await page.type('#p', 'ig-Pass-9'); await page.type('#u', 'iguser');
  await page.click('#go'); await until(async () => await count() === 2, 'formless capture');
  const ig = (await ask('pending')).ok.find(x => x.password === 'ig-Pass-9');
  assert.deepEqual([ig.email, ig.username], ['ig@example.com', 'iguser']); await ask('discardPending', { id: ig.id }); step('formless sign-up captured');
  await fill('/login', { '[name=email]': 'bob@example.com', '#p': 'first-Pass-1' }); await page.click('#go'); await sleep(500);
  assert.equal(await count(), 1); step('sign-in form ignored');
  assert.equal((await ask('list')).ok.length, 0); step('nothing saved before confirmation');

  const popup = await browser.newPage();
  await popup.setViewport({ width: 380, height: 600 }); await popup.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
  await popup.goto(base + 'popup.html');
  await popup.bringToFront();
  await popup.waitForSelector('article');
  await popup.screenshot({ path: `${shots}/popup-review.png` });
  await button(popup, 'Save');
  await until(async () => (await ask('list')).ok.length === 1, 'saved');
  assert.equal(await count(), 0); step('reviewed and saved from the popup');

  await ask('lock');
  assert.equal((await ask('list')).error, 'The vault is locked');
  await fill('/change', { '#c': 'first-Pass-1', '#p': 'second-Pass-2', '#q': 'second-Pass-2' }); await page.click('#go');
  await until(async () => await count() === 1, 'sealed capture');
  const raw = await worker.evaluate(() => new Promise(r => { const o = indexedDB.open('localvault', 1); o.onsuccess = () => { const q = o.result.transaction('pending').objectStore('pending').getAll(); q.onsuccess = () => r(JSON.stringify(q.result)); }; }));
  assert.ok(!raw.includes('second-Pass') && !raw.includes('localhost')); step('capture while locked is sealed');
  assert.match((await ask('unlock', { kind: 'master', secret: 'nope' })).error, /not correct/);
  await popup.bringToFront();
  await popup.waitForSelector('#unlock'); await popup.locator('#unlock').fill(PW); await button(popup, 'Unlock');
  await popup.waitForSelector('article');
  assert.match(await text(popup), /Password change/);
  await button(popup, 'Save');
  await until(async () => await count() === 0, 'change saved');
  const [sum] = (await ask('list')).ok, entry = (await ask('get', { id: sum.id })).ok;
  assert.equal(entry.fields.password, 'second-Pass-2');
  assert.equal(entry.history[0].value, 'first-Pass-1'); step('password change updates the entry and keeps history');

  const HEAD = { renewals: 'Renewals', entries: 'Entries', entry: 'localhost', new: 'New payment card', inventory: 'Account inventory', health: 'Health checks', recovery: 'Recovery tracker', backup: 'Backup', settings: 'Settings', proof: 'Proof' };
  for (const r of ['renewals', 'entries', 'entry/' + sum.id, 'new/card', 'inventory', 'health', 'recovery', 'backup', 'settings', 'proof']) {
    await dash.bringToFront(); await dash.evaluate(r => { location.hash = '#/' + r; }, r); await sleep(500);
    const [h, err] = await dash.evaluate(() => [document.querySelector('main h1')?.textContent, [...document.querySelectorAll('.error')].some(e => !e.hidden)]);
    assert.equal(h, HEAD[r.split('/')[0]], errors.join(' | ')); assert.equal(err, false);
    await dash.screenshot({ path: `${shots}/${r.split('/')[0]}.png` });
  }
  await dash.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]); await dash.evaluate(() => { location.hash = '#/entries'; }); await sleep(400); await dash.screenshot({ path: `${shots}/entries-dark.png` }); await dash.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]); await dash.evaluate(() => { location.hash = '#/proof'; }); await sleep(400);
  assert.ok(!(await text(dash)).includes('Not expected'));
  await dash.evaluate(() => { location.hash = '#/entries'; }); await sleep(400);
  await dash.click('a.entry'); await dash.waitForSelector('.drawer h1'); await dash.screenshot({ path: shots + '/drawer.png' }); step('entry opens in the side drawer');
  await page.goto(site + '/login'); await page.bringToFront();
  const other = (await ask('save', { entry: { type: 'login', title: 'other', fields: { url: 'https://example.com', password: 'x' } } })).ok;
  assert.equal((await ask('fill', { id: other.id })).error, 'This login is for a different site'); await ask('trash', { id: other.id, deleted: true }); await ask('purge', { id: other.id });
  await page.bringToFront(); assert.equal((await ask('fill', { id: sum.id })).ok, 3);
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('input')].map(x => x.value)), ['bob@example.com', 'second-Pass-2']); step('fills a login on its own site only');
  const lg = (await ask('save', { entry: { type: 'login', title: 'login test', fields: { url: site + '/login', email: 'carol@example.com', password: 'carol-Pass-3' } } })).ok;
  assert.equal((await ask('login', { id: lg.id })).ok, true);
  const lt = await (await browser.waitForTarget(t => t.url() === site + '/login' && t !== page.target())).page();
  await until(async () => (await lt.evaluate(() => [...document.querySelectorAll('input')].map(x => x.value).join())) === 'carol@example.com,carol-Pass-3', 'log in fills ' + await lt.evaluate(() => [...document.querySelectorAll('input')].map(x => x.value).join()) + ' ' + lt.url());
  await lt.close(); step('Log in opens the site and fills it');
  await page.bringToFront(); await page.goto(site + '/login'); await page.click('#p'); await sleep(600);
  assert.equal(await page.evaluate(() => !!document.querySelector('localvault-key')), true);
  await ask('purge', { id: lg.id }); step('key button appears in sign-in boxes');
  await dash.bringToFront();
  await dash.bringToFront(); await dash.evaluate(() => { location.hash = '#/new/login'; }); await sleep(300);
  await button(dash, 'Generate strong password'); assert.equal((await dash.$eval('#f-password', i => i.value)).length, 20); step('password generator');
  await dash.evaluate(() => { location.hash = '#/proof'; }); await sleep(400); step('every page renders');
  assert.match(await text(dash), /Network requests seen\s+0/);
  for (const ctx of [dash, worker]) assert.equal(await ctx.evaluate(u => fetch(u).then(() => 'sent', () => 'blocked'), site + '/x'), 'blocked');
  step('CSP blocks connections from pages and worker');
  errors.length = 0;

  await ask('clipboard');
  assert.ok(await worker.evaluate(() => chrome.offscreen.hasDocument())); step('clipboard clearing scheduled');
  const r = (await ask('export', { pass: 'export passphrase' })).ok;
  const pre = (await ask('importPreview', { text: r.text, secret: 'export passphrase', policy: 'newer' })).ok;
  assert.deepEqual([pre.same, pre.add.length], [1, 0]); step('export opens and previews');
  {
    // The phone viewer opens the same export from a file:// page with no network.
    writeFileSync(resolve('.test/phone.lvault'), r.text);
    const v = await browser.newPage(), verr = [], reqs = [];
    v.on('console', m => m.type() === 'error' && verr.push(m.text())); v.on('pageerror', e => verr.push(e.message));
    v.on('request', q => { if (!/^(file|data):/.test(q.url())) reqs.push(q.url()); });
    await v.goto('file:///' + resolve('.test/LocalVault-Viewer.html').replaceAll('\\', '/'));
    await (await v.$('input[type=file]')).uploadFile(resolve('.test/phone.lvault'));
    await v.waitForSelector('#s');
    assert.match(await v.$eval('label[for=s]', l => l.textContent), /Passphrase/);
    await v.type('#s', 'export passphrase'); await v.click('button.primary');
    await v.waitForSelector('.entry', { timeout: 30000 });
    assert.ok(await v.evaluate(() => document.querySelectorAll('.entry').length) >= 1);
    await v.click('.entry'); await v.waitForSelector('.field');
    await v.screenshot({ path: `${shots}/viewer.png` });
    await v.click('header button'); await v.waitForSelector('input[type=file]');
    assert.deepEqual([verr, reqs], [[], []]); await v.close(); step('phone viewer opens the export offline');
  }
  {
    // QR transfer: the dashboard shows moving codes; the viewer reads them through the camera.
    // Headless Chrome has no QR reader, so a stand-in BarcodeDetector hands the viewer real frames made from a real export.
    await dash.bringToFront(); await dash.goto(base + 'dashboard.html#/backup'); await dash.reload();
    await (await dash.waitForSelector('xpath/.//button[contains(., "Show QR codes")]')).click();
    await dash.waitForSelector('canvas.qr');
    assert.match(await dash.$eval('.qr-send [role=status]', e => e.textContent), /Code \d+ of \d+/);
    assert.ok(await dash.$eval('canvas.qr', c => c.width > 400 && c.getContext('2d').getImageData(27, 27, 1, 1).data[0] === 0 && c.getContext('2d').getImageData(10, 10, 1, 1).data[0] === 255));
    await dash.screenshot({ path: shots + '/qr-send.png' });
    const qr = await import(pathToFileURL(resolve('.test/transfer.mjs')).href);
    const text = (await ask('export', { pass: null })).ok.text, frames = await qr.makeFrames(text);
    const v = await browser.newPage(), verr = [];
    v.on('pageerror', e => verr.push(e.message)); v.on('console', m => m.type() === 'error' && verr.push(m.text()));
    await v.evaluateOnNewDocument(fs => {
      let k = 0; const order = [...fs, ...fs].sort(() => Math.random() - 0.5);
      window.BarcodeDetector = class { async detect() { k++; return k % 3 === 0 ? [] : [{ rawValue: order[k % order.length] }]; } };
    }, frames);
    await v.goto(pathToFileURL(resolve('.test/LocalVault-Viewer.html')).href);
    await (await v.waitForSelector('xpath/.//button[contains(., "Scan from laptop")]')).click();
    await v.waitForSelector('video.camera');
    await v.waitForSelector('#s', { timeout: 60000 });
    assert.match(await v.$eval('label[for=s]', l => l.textContent), /Master password/);
    assert.ok(await v.$('a[download$=".lvault"]'));
    await v.type('#s', PW); await v.click('button.primary');
    await v.waitForSelector('.entry', { timeout: 30000 });
    assert.deepEqual(verr, []); await v.close();
    await dash.bringToFront(); await dash.waitForSelector('xpath/.//button[contains(., "Show QR codes")]'); // hiding the tab stopped the codes
    step('QR transfer from dashboard to phone viewer');
  }
  const gcsv = { text: 'name,url,username,password,note\ninstagram.com,https://www.instagram.com/,me@x.co,ig-pw,\n', plain: true, policy: 'newer' };
  assert.equal((await ask('importPreview', gcsv)).ok.add.length, 1); assert.equal((await ask('importRun', gcsv)).ok, 1);
  assert.ok((await ask('list')).ok.some(e => e.domain === 'instagram.com' && e.email === 'me@x.co')); step('Google Passwords CSV imports');
  assert.equal((await ask('list')).ok.find(e => e.domain === 'instagram.com').imported, 'Google Passwords');
  await dash.bringToFront(); await dash.goto(base + 'dashboard.html#/entries'); await dash.reload(); await sleep(800);
  assert.match(await text(dash), /Saved in LocalVault[^]*Imported/); await dash.screenshot({ path: shots + '/imported.png' });
  await button(dash, 'Keep'); await until(async () => !(await ask('list')).ok.some(e => e.imported), 'kept');
  assert.ok(!(await ask('get', { id: (await ask('list')).ok.find(e => e.domain === 'instagram.com').id })).ok.tags.length); step('imported entries shown apart and kept');
  await dash.select('#mail', 'me@x.co'); await sleep(200);
  const shown = () => dash.evaluate(() => [...document.querySelectorAll('a.entry .strong')].map(x => x.textContent).join());
  await until(async () => await shown() === 'instagram.com', 'email filter');
  await dash.click('a.entry'); await dash.waitForSelector('.drawer a[target=_blank]'); await dash.screenshot({ path: shots + '/email-filter.png' }); step('email filter and clickable link');
  await dash.select('#sort', 'site'); await sleep(200);
  assert.ok(await dash.evaluate(() => document.querySelectorAll('.site-head').length > 0)); await dash.select('#sort', 'name');
  await dash.click('.pick'); await until(async () => (await text(dash)).includes('1 selected'), 'bulk select'); await button(dash, 'Clear'); step('sorting, site groups and bulk select');
  await dash.select('#mail', '');
  assert.equal(await page.evaluate(() => typeof chrome.runtime?.sendMessage), 'undefined'); step('web pages cannot message the extension');

  console.log('waiting 45 s to check that the worker stays unlocked');
  await page.bringToFront(); await dash.goto('about:blank'); await popup.close(); await sleep(45000);
  await dash.goto(base + 'dashboard.html');
  assert.equal((await ask('status')).ok.unlocked, true); step('stays unlocked past the 30 s worker limit');
  assert.equal(await worker.evaluate(() => chrome.offscreen.hasDocument()), false); step('clipboard document closed itself');
  await ask('lock');
  for (let i = 0; i < 5; i++) await ask('unlock', { kind: 'master', secret: 'bad' });
  assert.match((await ask('unlock', { kind: 'master', secret: PW })).error, /Too many attempts/); step('unlock attempts are throttled');
  await sleep(2500);
  assert.equal((await ask('unlock', { kind: 'recovery', secret: key })).error, undefined); step('recovery key unlocks');
  await ask('lock'); await dash.goto(base + 'dashboard.html'); await dash.bringToFront();
  await dash.locator('::-p-xpath(//button[starts-with(normalize-space(.),"Forgot master password")])').click();
  await dash.locator('#rk-reset').fill(key); await dash.locator('#np').fill('new maple harbor quartz'); await dash.locator('#np2').fill('new maple harbor quartz');
  await dash.screenshot({ path: shots + "/reset.png" });
  await button(dash, 'Reset master password'); await until(async () => (await text(dash)).includes('Entries'), 'reset done');
  await ask('lock'); assert.equal((await ask('unlock', { kind: 'master', secret: 'new maple harbor quartz' })).error, undefined); step('master password reset with the recovery key');
  await dash.evaluate(() => localStorage.setItem('theme', 'dark')); await dash.reload(); await sleep(500); await dash.screenshot({ path: shots + "/theme-dark.png" });
  await dash.evaluate(() => localStorage.setItem('theme', 'light')); await dash.reload(); await sleep(500); await dash.screenshot({ path: shots + "/theme-light.png" });
  assert.deepEqual(errors, []);
  console.log('E2E passed in', await browser.version());
} finally { await browser.close(); server.close(); }
