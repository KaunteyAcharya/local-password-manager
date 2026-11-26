import type { Entry } from './schema';

export interface Issue { id: string; title: string; detail: string }
export interface Health { reused: Issue[]; weak: Issue[]; old: Issue[]; no2fa: Issue[]; noRecovery: Issue[]; duplicate: Issue[]; stale: Issue[]; groups: string[][] }
const DAY = 864e5;

export function health(all: Entry[], score: (pw: string, ctx: string[]) => number, domainOf: (url: string) => string, now = Date.now()): Health {
  const h: Health = { reused: [], weak: [], old: [], no2fa: [], noRecovery: [], duplicate: [], stale: [], groups: [] };
  const logins = all.filter(e => e.type === 'login' && !e.deletedAt);
  const group = (key: (e: Entry) => string) => {
    const m = new Map<string, Entry[]>();
    for (const e of logins) { const k = key(e); if (k) m.set(k, [...(m.get(k) ?? []), e]); }
    return [...m.values()].filter(g => g.length > 1);
  };
  const names = (g: Entry[], e: Entry) => g.filter(x => x !== e).map(x => x.title).join(', ');
  for (const g of group(e => e.fields.password ?? '')) for (const e of g) h.reused.push({ id: e.id, title: e.title, detail: `Same password as ${names(g, e)}` });
  for (const g of group(e => { const d = domainOf(e.fields.url ?? ''), u = (e.fields.username || e.fields.email || '').toLowerCase(); return d && u ? `${d}|${u}` : ''; }))
    h.groups.push(g.map(e => e.id)), g.forEach(e => h.duplicate.push({ id: e.id, title: e.title, detail: `Looks the same as ${names(g, e)}` }));
  for (const e of logins) {
    const f = e.fields, add = (k: Exclude<keyof Health, 'groups'>, detail: string) => h[k].push({ id: e.id, title: e.title, detail });
    if (f.password && score(f.password, [f.username, f.email, e.title].filter(Boolean)) < 3) add('weak', 'Easy to guess');
    const changed = Date.parse(f.passwordChanged ?? '') || e.createdAt;
    if (f.password && now - changed > 365 * DAY) add('old', `Last changed ${Math.floor((now - changed) / DAY)} days ago`);
    if (!f.totp && !f.backupCodes && !f.passkeyNotes) add('no2fa', 'No 2FA or passkey recorded');
    if (!f.recoveryEmail && !f.recoveryPhone && !f.backupCodes && !f.securityQA) add('noRecovery', 'No recovery details recorded');
    if (now - e.updatedAt > 730 * DAY) add('stale', 'Not touched for two years. Consider closing it');
  }
  return h;
}
