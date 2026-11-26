import { IMPORTED, type Entry, type EntryType } from './schema';

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"' && cell === '') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(x => x.trim()));
}

const mk = (type: EntryType, title: string, fields: Record<string, string>, notes = '', tags: string[] = []): Entry => {
  const now = Date.now();
  return { id: crypto.randomUUID(), type, title: title || fields.url || 'Untitled', fields: Object.fromEntries(Object.entries(fields).filter(x => x[1])), notes, tags, createdAt: now, updatedAt: now, history: [] };
};
const login = (title: string, url: string, user: string, password: string, totp: string, notes: string, tags: string[]) =>
  mk('login', title, { url, username: user, ...(/^\S+@\S+\.\S+$/.test(user) ? { email: user } : {}), password, totp }, notes, tags);

const ALIASES = {
  title: ['name', 'title', 'account'], url: ['url', 'login_uri', 'web site', 'website', 'uri'], user: ['username', 'login_username', 'login name', 'user name', 'login', 'email'],
  password: ['password', 'login_password'], totp: ['login_totp', 'totp', 'otpauth', 'otp'], notes: ['note', 'notes', 'comments', 'extra'], tag: ['folder', 'group', 'grouping'],
};

/** Accepts Chrome/Edge/Firefox CSV, Bitwarden CSV and unencrypted JSON, and KeePass/KeePassXC CSV. */
export function importPlain(input: string): Entry[] {
  const text = input.replace(/^﻿/, '');
  const tag = (list: Entry[], from: string) => list.map(e => ({ ...e, tags: [...e.tags, IMPORTED + from] }));
  if (/^\s*\{/.test(text)) return tag(bitwarden(text), 'Bitwarden');
  const [head, ...rows] = parseCsv(text);
  if (!head) throw new Error('The file is empty');
  const h = head.map(x => x.trim().toLowerCase());
  const col = (k: keyof typeof ALIASES) => { for (const a of ALIASES[k]) { const i = h.indexOf(a); if (i >= 0) return i; } return -1; };
  const c = { title: col('title'), url: col('url'), user: col('user'), password: col('password'), totp: col('totp'), notes: col('notes'), tag: col('tag') };
  if (c.password < 0) throw new Error('No password column was found in this CSV');
  const from = h.join(',') === 'name,url,username,password,note' ? 'Google Passwords' : h.includes('login_uri') ? 'Bitwarden' : h.includes('httprealm') ? 'Firefox' : h.includes('group') || h.includes('grouping') ? 'KeePass' : 'a CSV file';
  return tag(rows.map(r => {
    const g = (i: number) => (i >= 0 ? r[i] ?? '' : '');
    const isNote = h.includes('login_uri') && g(h.indexOf('type')) === 'note';
    return isNote ? mk('note', g(c.title), { body: g(c.notes) }) : login(g(c.title), g(c.url), g(c.user), g(c.password), g(c.totp), g(c.notes), g(c.tag) ? [g(c.tag)] : []);
  }), from);
}

function bitwarden(text: string): Entry[] {
  let j: any;
  try { j = JSON.parse(text); } catch { throw new Error('This JSON file could not be read'); }
  if (j.encrypted) throw new Error('This Bitwarden export is encrypted. Export it as unencrypted JSON, or use CSV');
  if (!Array.isArray(j.items)) throw new Error('This is not a Bitwarden export');
  const str = (x: unknown) => (typeof x === 'string' ? x : '');
  return j.items.map((i: any) => {
    const t = str(i.name), custom = (i.fields ?? []).map((f: any) => `${str(f.name)}: ${str(f.value)}`).join('\n');
    const n = [str(i.notes), custom].filter(Boolean).join('\n');
    if (i.type === 2) return mk('note', t, { body: n });
    if (i.type === 3) return mk('card', t, { holder: str(i.card?.cardholderName), number: str(i.card?.number), expiry: [str(i.card?.expMonth), str(i.card?.expYear)].filter(Boolean).join('/'), cvv: str(i.card?.code) }, n);
    if (i.type !== 1) {
      const rest = Object.entries(i.identity ?? i.sshKey ?? {}).filter(x => str(x[1])).map(x => `${x[0]}: ${x[1]}`);
      const body = [n, ...rest].filter(Boolean).join('\n');
      return i.type === 4 ? mk('identity', t, { name: [str(i.identity?.firstName), str(i.identity?.lastName)].join(' ').trim() }, body) : mk('note', t, { body });
    }
    const e = login(t, str(i.login?.uris?.[0]?.uri), str(i.login?.username), str(i.login?.password), str(i.login?.totp), n, []);
    for (const p of i.passwordHistory ?? []) if (str(p.password)) e.history.push({ field: 'password', value: p.password, at: Date.parse(p.lastUsedDate) || e.createdAt });
    return e;
  });
}
