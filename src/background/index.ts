import { api, SITES } from '../lib/browser';
import { Store } from '../vault/store';
import { Vault, sealPending, type Method } from '../vault/vault';
import { exportVault, openExport, planMerge, type Policy } from '../vault/backup';
import { importPlain } from '../vault/importers';
import { calibrate, DEFAULT_KDF } from '../crypto/crypto';
import { sha256, utf8, b64 } from '../crypto/bytes';
import { domainOf } from '../lib/domain';
import { DEFAULT_CONFIG, type Capture, type Config, type Entry, type Settings } from '../vault/schema';
import { delayMs } from './throttle';

const store = new Store();
let vault: Vault | null = null;
let lastActive = 0, lastTick = 0;
let ticker: ReturnType<typeof setInterval> | undefined;

const config = async (): Promise<Config> => ({ ...DEFAULT_CONFIG, ...((await api.storage.local.get('config')).config as Partial<Config> | undefined) });
const kdfNow = () => vault?.header.slots.find(s => s.kind === 'master')?.kdf ?? DEFAULT_KDF;

function need(): Vault {
  if (!vault) throw new Error('The vault is locked');
  return vault;
}

async function badge() {
  const n = (await store.pending()).length;
  await api.action.setBadgeText({ text: n ? String(n) : '' });
  await api.action.setBadgeBackgroundColor({ color: '#b45309' });
}

const changed = () => void api.runtime.sendMessage({ t: 'changed' }).catch(() => {});

function lock() {
  vault = null;
  clearInterval(ticker);
  changed();
}

function onUnlocked(v: Vault) {
  vault = v;
  lastActive = lastTick = Date.now();
  api.idle.setDetectionInterval(Math.max(15, v.settings.autoLockMin * 60));
  clearInterval(ticker);
  // Calling an extension API keeps the worker, and so the in-memory keys, alive until the auto-lock deadline.
  ticker = setInterval(() => {
    const now = Date.now();
    const slept = now - lastTick > 90e3 && v.settings.lockOnSystemLock;
    lastTick = now;
    if (slept || now - lastActive > v.settings.autoLockMin * 60e3) lock();
    else void api.runtime.getPlatformInfo();
  }, 20e3);
  changed();
}

async function purgePending() {
  const days = (await config()).pendingDays, cut = Date.now() - days * 864e5;
  await store.delPending((await store.pending()).filter(p => p.at < cut).map(p => p.id));
  await badge();
}

async function syncCapture() {
  const on = await api.permissions.contains({ origins: SITES });
  const has = (await api.scripting.getRegisteredContentScripts({ ids: ['capture'] })).length > 0;
  if (on && !has) await api.scripting.registerContentScripts([{ id: 'capture', js: ['content.js'], matches: SITES, allFrames: true, runAt: 'document_start' }]);
  if (!on && has) await api.scripting.unregisterContentScripts({ ids: ['capture'] });
}

const recent = new Map<string, number>();
const rate = new Map<number, number[]>();

// Account names seen on sign-in forms, kept in memory only for 30 minutes, so a later change-password capture knows which account it is for.
const signedIn = new Map<string, { username: string; email: string; phone: string; at: number }>();
function onSignedIn(who: any, sender: chrome.runtime.MessageSender) {
  if (!sender.tab || !sender.url || sender.tab.incognito) return;
  const domain = domainOf(sender.url), s = (v: unknown) => (typeof v === 'string' ? v.slice(0, 256) : '');
  if (!domain) return;
  if (signedIn.size > 100) signedIn.clear();
  signedIn.set(domain, { username: s(who?.username), email: s(who?.email), phone: s(who?.phone), at: Date.now() });
}

async function autoLogin(tabId: number, e: Entry) {
  const user = e.fields.username || e.fields.email || e.fields.phone || '', want = domainOf(e.fields.url!);
  let userDone = false;
  for (let i = 0; i < 30; i++) {
    await new Promise(r => setTimeout(r, 1000));
    const t = await api.tabs.get(tabId).catch(() => null);
    if (!t || !vault) return;
    if (t.status !== 'complete' || !t.url || domainOf(t.url) !== want) continue;
    const [r] = await api.scripting.executeScript({ target: { tabId }, func: fillPage, args: [userDone ? '' : user, e.fields.password ?? '', true] }).catch(() => [null]);
    const n = (r?.result as number) ?? 0;
    if (n & 2) return;
    if (n & 1) { userDone = true; await new Promise(r => setTimeout(r, 1500)); }
  }
}

/** The in-page key button. Lists only usernames for the page's own site, and fills only that site, in the frame that asked. */
async function pageFill(m: any, sender: chrome.runtime.MessageSender) {
  if (!vault || !sender.tab?.id || !sender.url || !/^https?:/.test(sender.url)) return null;
  if (sender.tab.incognito && !(await config()).allowIncognito) return null;
  const domain = domainOf(sender.url);
  if (!domain || blocked(vault, domain, sender.tab.url ?? '')) return null;
  const mine = (await vault.list()).filter(e => e.type === 'login' && !e.deletedAt && e.domain === domain);
  if (m.t === 'suggest') return { items: mine.map(e => ({ id: e.id, label: e.username || e.email || e.phone || e.title })) };
  if (typeof m.id !== 'string' || !mine.some(e => e.id === m.id)) return null;
  const e = await vault.get(m.id);
  lastActive = Date.now();
  await api.scripting.executeScript({ target: { tabId: sender.tab.id, frameIds: [sender.frameId ?? 0] }, func: fillPage, args: [e.fields.username || e.fields.email || e.fields.phone || '', e.fields.password ?? '', false] });
  return { ok: true };
}

const activeTab = async () => (await api.tabs.query({ active: true, lastFocusedWindow: true }))[0];

/** Runs inside the page. Fills visible boxes the way typing would; with submit, presses the sign-in or next button. Returns 1 for the user box and 2 for the password box. */
function fillPage(user: string, password: string, submit = false): number {
  const seen = (el: HTMLElement) => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return r.width > 20 && r.height > 8 && s.visibility === 'visible' && s.display !== 'none' && !(el as HTMLInputElement).disabled && !(el as HTMLInputElement).readOnly; };
  const set = (el: HTMLInputElement, v: string) => { if (el.value === v) return; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
  const inputs = [...document.querySelectorAll('input')].filter(seen);
  const pw = inputs.find(i => i.type === 'password');
  const users = inputs.filter(i => ['text', 'email', 'tel', ''].includes(i.type) && !/search|otp|code|captcha/i.test(i.name + i.id + i.autocomplete));
  const before = pw ? users.filter(i => i.compareDocumentPosition(pw) & Node.DOCUMENT_POSITION_FOLLOWING) : users;
  const u = before.find(i => /username|email/.test(i.autocomplete)) ?? before[before.length - 1];
  let n = 0;
  if (u && user) { set(u, user); n |= 1; }
  if (pw && password) { set(pw, password); n |= 2; pw.focus(); }
  if (submit && n) {
    const box = (pw ?? u)!, scope = box.form ?? box.closest('div,section,main') ?? document.body;
    const buttons = [...scope.querySelectorAll<HTMLElement>('button,input[type=submit],[role=button]')].filter(seen);
    const label = (x: HTMLElement) => (x.textContent || (x as HTMLInputElement).value || x.getAttribute('aria-label') || '').trim();
    const go = buttons.find(x => /^(log ?in|sign ?in|continue|next|submit)/i.test(label(x)) && !/google|apple|facebook|microsoft|github|sso|passkey/i.test(label(x)))
      ?? buttons.find(x => (x as HTMLButtonElement).type === 'submit');
    if (go) setTimeout(() => go.click(), 150); else if (box.form) setTimeout(() => box.form!.requestSubmit(), 150);
  }
  return n;
}

async function onCapture(found: any, sender: chrome.runtime.MessageSender) {
  const header = await store.header();
  if (!header || !sender.tab || !sender.url) return;
  const cfg = await config();
  if (sender.tab.incognito && !cfg.allowIncognito) return;
  const s = (v: unknown) => (typeof v === 'string' ? v.slice(0, 1024) : '');
  const clean = (u: string) => { try { const x = new URL(u); return x.origin + x.pathname; } catch { return ''; } };
  // The site is taken from the browser, never from the page. Query strings are dropped because reset links carry tokens there.
  const url = clean(sender.url), domain = domainOf(sender.url), topUrl = clean(sender.tab.url ?? '');
  if (!domain || !s(found?.password) || !['signup', 'change'].includes(found.kind)) return;
  if (vault && blocked(vault, domain, topUrl)) return;

  const now = Date.now(), tab = sender.tab.id ?? -1;
  const hits = (rate.get(tab) ?? []).filter(t => now - t < 60e3);
  if (hits.length >= 10) return;
  rate.set(tab, [...hits, now]);
  const key = await sha256(`${domain}|${found.password}`);
  for (const [k, t] of recent) if (now - t > 60e3) recent.delete(k);
  if (recent.has(key)) return;
  recent.set(key, now);
  if ((await store.pending()).length >= 50) return;

  const seen = signedIn.get(domain), known = found.kind === 'change' && !found.username && !found.email && !found.phone && seen && now - seen.at < 30 * 60e3 ? seen : null;
  const c: Capture = { kind: found.kind, username: s(known?.username ?? found.username), email: s(known?.email ?? found.email), phone: s(known?.phone ?? found.phone), password: s(found.password), url, topUrl, domain, frame: sender.frameId !== 0, incognito: !!sender.tab.incognito, at: now };
  await store.addPending(await sealPending(header, c));
  await badge();
}

const blocked = (v: Vault, domain: string, topUrl: string) => v.settings.neverSave.includes(domain) || v.settings.neverSave.includes(domainOf(topUrl));

let unlocking: Promise<unknown> = Promise.resolve();
function unlock(m: Method): Promise<void> {
  const p = unlocking.then(async () => {
    const st = (await api.storage.local.get('throttle')).throttle as { fails: number; until: number } | undefined;
    const wait = (st?.until ?? 0) - Date.now();
    if (wait > 0) throw new Error(`Too many attempts. Wait ${Math.ceil(Math.min(wait, 900e3) / 1000)} seconds`);
    try {
      onUnlocked(await Vault.unlock(store, m, domainOf));
      await api.storage.local.remove('throttle');
    } catch (e) {
      if (/not correct/.test((e as Error).message)) {
        const fails = (st?.fails ?? 0) + 1;
        await api.storage.local.set({ throttle: { fails, until: Date.now() + delayMs(fails) } });
      }
      throw e;
    }
  });
  unlocking = p.catch(() => {});
  return p;
}

const exportName = () => `localvault-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}.lvault`;

async function maybeAutoExport() {
  const v = vault;
  if (!v || !v.settings.autoExport || v.damaged || v.settings.newSinceExport === 0) return;
  const due = Date.now() - v.settings.lastExport > v.settings.backupDays * 864e5 || v.settings.newSinceExport >= v.settings.backupEntries;
  if (!due || !(await api.permissions.contains({ permissions: ['downloads'] }))) return;
  const text = await exportVault(v, null, kdfNow());
  // Chromium workers cannot make blob URLs, and Firefox does not accept data URLs here.
  const blob = typeof URL.createObjectURL === 'function';
  const url = blob ? URL.createObjectURL(new Blob([text])) : `data:application/octet-stream;base64,${b64(utf8(text))}`;
  await api.downloads.download({ url, filename: `LocalVault/${exportName()}`, saveAs: false, conflictAction: 'uniquify' });
  if (blob) setTimeout(() => URL.revokeObjectURL(url), 60e3);
  await v.setSettings({ lastExport: Date.now(), newSinceExport: 0 });
}
const autoExport = () => void maybeAutoExport().catch(() => {});

async function clearClipboardLater(sec: number) {
  if (api.offscreen) {
    await api.offscreen.closeDocument().catch(() => {});
    await api.offscreen.createDocument({ url: `offscreen.html?s=${sec}`, reasons: ['CLIPBOARD' as chrome.offscreen.Reason], justification: 'Clears a copied password from the clipboard after a delay' });
  } else setTimeout(() => void navigator.clipboard.writeText('').catch(() => {}), sec * 1000);
}

const incoming = (m: any): Promise<Entry[]> => m.plain ? Promise.resolve(importPlain(m.text)) : openExport(m.text, m.secret, !!m.recovery);

const handlers: Record<string, (m: any) => Promise<unknown>> = {
  status: async () => {
    const st = await api.storage.local.get(['recoveryConfirmed']);
    return {
      exists: !!(await store.header()), unlocked: !!vault, recoveryConfirmed: st.recoveryConfirmed === true, pending: (await store.pending()).length,
      damaged: vault?.damaged ?? false, unreadable: vault?.unreadable ?? 0, settings: vault?.settings ?? null, config: await config(),
      capture: await api.permissions.contains({ origins: SITES }), kdf: vault ? kdfNow() : null,
    };
  },
  setup: async m => {
    const { vault: v, recoveryKey } = await Vault.create(store, m.password, await calibrate(m.memKiB), domainOf);
    await api.storage.local.set({ recoveryConfirmed: false });
    onUnlocked(v);
    return recoveryKey;
  },
  confirmRecovery: async () => { need(); await api.storage.local.set({ recoveryConfirmed: true }); },
  unlock: async m => {
    await unlock({ kind: m.kind === 'recovery' ? 'recovery' : 'master', secret: String(m.secret) });
    await purgePending();
  },
  lock: async () => lock(),
  list: async () => need().list(),
  get: async m => need().get(m.id),
  site: async () => { const t = await activeTab(); return t ? domainOf(t.url!) : ''; },
  login: async m => {
    const e = await need().get(m.id), url = e.fields.url ?? '';
    if (!/^https?:/i.test(url)) throw new Error('This login has no website address');
    if (!(await api.permissions.contains({ origins: SITES }))) throw new Error('Turn on automatic capture in Settings first. Logging in needs the same permission');
    // A saved sign-up or reset page is the wrong place to log in, so start from the site instead.
    const start = /sign-?up|regist|reset|forgot|create/i.test(new URL(url).pathname) ? new URL(url).origin : url;
    const tab = await api.tabs.create({ url: start });
    lastActive = Date.now();
    void autoLogin(tab.id!, e).catch(() => {});
    return true;
  },
  fill: async m => {
    const e = await need().get(m.id), t = await activeTab();
    if (!t?.id || !/^https?:/.test(t.url ?? '')) throw new Error('Open the sign-in page first');
    // Only ever fill the site the login was saved for, so a look-alike page gets nothing.
    if (!e.fields.url || domainOf(e.fields.url) !== domainOf(t.url!)) throw new Error('This login is for a different site');
    lastActive = Date.now();
    const [r] = await api.scripting.executeScript({ target: { tabId: t.id }, func: fillPage, args: [e.fields.username || e.fields.email || e.fields.phone || '', e.fields.password ?? '', false] });
    if (!r?.result) throw new Error('No sign-in box found on this page');
    return r.result;
  },
  all: async () => need().all(),
  save: async m => { const e = await need().save(m.entry); autoExport(); return e; },
  merge: async m => need().merge(Array.isArray(m.ids) ? m.ids.filter((x: unknown) => typeof x === 'string') : []),
  trash: async m => need().trash(m.id, !!m.deleted),
  purge: async m => need().purge(m.id),
  repair: async () => need().repair(),
  pending: async () => {
    const v = need(), { items, bad } = await v.pending();
    const drop = items.filter(p => blocked(v, p.domain, p.topUrl));
    // While damaged, unreadable captures are kept in case the sealing key can still be recovered from a backup.
    await store.delPending([...drop.map(p => p.id), ...(v.damaged ? [] : bad)]);
    await badge();
    return items.filter(p => !drop.includes(p)).sort((a, b) => b.at - a.at);
  },
  savePending: async m => { const e = await need().save(m.entry); await store.delPending([m.id]); await badge(); autoExport(); return e; },
  discardPending: async m => { need(); await store.delPending([m.id]); await badge(); },
  neverSave: async m => {
    const v = need();
    await v.setSettings({ neverSave: [...new Set([...v.settings.neverSave, String(m.domain)])] });
  },
  settings: async m => {
    const v = need(), s: Partial<Settings> = m.settings, num = (x: unknown, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(Number(x)) || lo));
    const out: Partial<Settings> = {};
    if (s.autoLockMin !== undefined) out.autoLockMin = num(s.autoLockMin, 1, 120);
    if (s.clipboardSec !== undefined) out.clipboardSec = num(s.clipboardSec, 5, 120);
    if (s.backupDays !== undefined) out.backupDays = num(s.backupDays, 1, 365);
    if (s.backupEntries !== undefined) out.backupEntries = num(s.backupEntries, 1, 500);
    if (s.lockOnSystemLock !== undefined) out.lockOnSystemLock = !!s.lockOnSystemLock;
    if (s.autoExport !== undefined) out.autoExport = !!s.autoExport;
    if (s.neverSave !== undefined) out.neverSave = s.neverSave.filter(x => typeof x === 'string');
    await v.setSettings(out);
    onUnlocked(v);
  },
  config: async m => {
    need();
    const c = await config();
    await api.storage.local.set({ config: { allowIncognito: m.config.allowIncognito ?? c.allowIncognito, pendingDays: Math.min(90, Math.max(1, Math.round(Number(m.config.pendingDays ?? c.pendingDays)) || 7)) } });
    await purgePending();
  },
  rekey: async m => {
    const kdf = m.password !== undefined ? await calibrate(m.memKiB) : kdfNow();
    const rk = await need().rekey({ kind: m.useRecovery ? 'recovery' : 'master', secret: m.secret }, { password: m.password, recovery: !!m.recovery, kdf });
    if (rk) await api.storage.local.set({ recoveryConfirmed: false });
    return rk;
  },
  export: async m => ({ name: exportName(), text: await exportVault(need(), m.pass ?? null, kdfNow()) }),
  exported: async () => need().setSettings({ lastExport: Date.now(), newSinceExport: 0 }),
  importPreview: async m => {
    const p = planMerge(await need().all(), await incoming(m), m.policy as Policy);
    return { add: p.add.map(e => e.title), update: p.update.map(e => e.title), same: p.same, conflicts: p.conflicts };
  },
  importRun: async m => {
    const v = need(), p = planMerge(await v.all(), await incoming(m), m.policy as Policy);
    await v.putMany([...p.add, ...p.update]);
    return p.add.length + p.update.length;
  },
  clipboard: async () => clearClipboardLater(need().settings.clipboardSec),
  network: async () => countNetwork(),
};

function countNetwork(): number {
  const own = api.runtime.getURL('');
  return performance.getEntriesByType('resource').filter(e => !e.name.startsWith(own) && /^(https?|wss?):/.test(e.name)).length;
}

api.runtime.onMessage.addListener((m: any, sender, reply) => {
  if (sender.id !== api.runtime.id || !m || typeof m.t !== 'string') return;
  const fromUi = sender.url?.startsWith(api.runtime.getURL(''));
  if (!fromUi) {
    if (m.t === 'capture') void onCapture(m.found, sender).catch(() => {});
    if (m.t === 'signedIn') onSignedIn(m.who, sender);
    if (m.t === 'suggest' || m.t === 'fillMe') { pageFill(m, sender).then(reply, () => reply(null)); return true; }
    return;
  }
  const h = Object.hasOwn(handlers, m.t) ? handlers[m.t] : undefined;
  if (!h) return;
  if (!['status', 'network'].includes(m.t)) lastActive = Date.now();
  h(m).then(ok => reply({ ok: ok ?? null }), e => reply({ error: e instanceof Error ? e.message : 'Something went wrong' }));
  return true;
});

api.idle.onStateChanged.addListener(s => {
  if (!vault) return;
  if (s === 'locked' ? vault.settings.lockOnSystemLock : s === 'idle') lock();
});
api.permissions.onAdded.addListener(() => void syncCapture());
api.permissions.onRemoved.addListener(() => void syncCapture());
api.runtime.onInstalled.addListener(d => {
  void syncCapture();
  if (d.reason === 'install') void api.tabs.create({ url: api.runtime.getURL('dashboard.html') });
});
api.runtime.onStartup.addListener(() => { void syncCapture(); void purgePending(); });
void api.alarms.create('purge', { periodInMinutes: 60 });
api.alarms.onAlarm.addListener(a => { if (a.name === 'purge') void purgePending(); });
api.tabs.onRemoved.addListener(id => rate.delete(id));
