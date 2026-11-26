import type { KdfParams, Sealed } from '../crypto/crypto';
import type { Enc } from '../crypto/bytes';

export const SCHEMA = 1;

export interface Slot { id: string; kind: 'master' | 'recovery' | 'passphrase'; salt: string; kdf: KdfParams | null; wrapped: Enc }
export interface Header { format: 'localvault'; schema: number; vaultId: string; createdAt: number; slots: Slot[]; seal: { pub: string; priv: Enc }; settings: Enc; mac: string }
export interface EntryBlob { v: 1; id: string; key: Enc; data: Enc }
export interface PendingBlob { id: string; at: number; sealed: Sealed }

export type EntryType = 'login' | 'wifi' | 'license' | 'apikey' | 'bank' | 'card' | 'note' | 'identity' | 'will';
export interface HistoryItem { field: string; value: string; at: number }
export interface Entry {
  id: string; type: EntryType; title: string; fields: Record<string, string>; tags: string[]; notes: string;
  createdAt: number; updatedAt: number; history: HistoryItem[]; deletedAt?: number;
}
export interface Summary { id: string; type: EntryType; title: string; domain: string; url: string; username: string; email: string; phone: string; plan: string; tags: string[]; accountCreated: string; createdAt: number; updatedAt: number; deletedAt?: number; imported: string }

/** Tag that marks an imported entry until the owner keeps it. */
export const IMPORTED = 'Imported from ';

export interface Settings { autoLockMin: number; lockOnSystemLock: boolean; clipboardSec: number; backupDays: number; backupEntries: number; autoExport: boolean; neverSave: string[]; lastExport: number; newSinceExport: number }
export const DEFAULT_SETTINGS: Settings = { autoLockMin: 10, lockOnSystemLock: true, clipboardSec: 20, backupDays: 30, backupEntries: 10, autoExport: false, neverSave: [], lastExport: 0, newSinceExport: 0 };

/** Non-sensitive preferences that must be readable while locked. */
export interface Config { allowIncognito: boolean; pendingDays: number }
export const DEFAULT_CONFIG: Config = { allowIncognito: false, pendingDays: 7 };

export interface Capture { kind: 'signup' | 'change'; username: string; email: string; phone: string; password: string; url: string; topUrl: string; domain: string; frame: boolean; incognito: boolean; at: number }
export interface Pending extends Capture { id: string }

export interface FieldDef { key: string; label: string; secret?: true; kept?: true; multi?: true; kind?: 'date' | 'url' }
const f = (key: string, label: string, o: Partial<FieldDef> = {}): FieldDef => ({ key, label, ...o });
const S = { secret: true, kept: true } as const;
export const TYPES: Record<EntryType, { label: string; warn?: string; fields: FieldDef[] }> = {
  login: { label: 'Login', fields: [f('url', 'Website address', { kind: 'url' }), f('username', 'Username'), f('email', 'Email used'), f('phone', 'Phone used'), f('password', 'Password', S),
    f('totp', 'TOTP secret or otpauth:// link', S), f('backupCodes', '2FA backup codes', { secret: true, multi: true, kept: true }), f('recoveryEmail', 'Recovery email'), f('recoveryPhone', 'Recovery phone'),
    f('securityQA', 'Security questions and answers', { secret: true, multi: true, kept: true }), f('passkeyNotes', 'Passkey notes', { multi: true }), f('accountCreated', 'Account created', { kind: 'date' }),
    f('passwordChanged', 'Password last changed', { kind: 'date' }), f('plan', 'Plan or tier'), f('renews', 'Renews or expires', { kind: 'date' }), f('cost', 'Cost per renewal'), f('passwordRules', 'Site password rules')] },
  wifi: { label: 'Wi-Fi / router', fields: [f('ssid', 'Network name'), f('password', 'Wi-Fi password', S), f('security', 'Security type'), f('routerUrl', 'Router address'), f('adminUser', 'Router admin user'), f('adminPassword', 'Router admin password', S)] },
  license: { label: 'Software license', fields: [f('product', 'Product'), f('key', 'License key', S), f('email', 'Registered email'), f('expires', 'Expires', { kind: 'date' })] },
  apikey: { label: 'API key / token', fields: [f('service', 'Service'), f('keyId', 'Key ID'), f('secretKey', 'Secret', S), f('scopes', 'Scopes'), f('expires', 'Expires', { kind: 'date' })] },
  bank: { label: 'Bank account', fields: [f('bank', 'Bank'), f('holder', 'Account holder'), f('account', 'Account number', S), f('routing', 'IFSC / routing / sort code'), f('iban', 'IBAN', S), f('pin', 'PIN', S)] },
  card: { label: 'Payment card', warn: 'Storing card numbers raises the cost of a compromise. Save only cards you need, and consider leaving the security code out.', fields: [f('holder', 'Name on card'), f('number', 'Card number', S), f('expiry', 'Expiry (MM/YY)'), f('cvv', 'Security code (optional)', S), f('pin', 'PIN (optional)', S)] },
  note: { label: 'Secure note', fields: [f('body', 'Note', { multi: true, secret: true, kept: true })] },
  identity: { label: 'Identity document', fields: [f('docType', 'Document type'), f('name', 'Full name'), f('number', 'Document number', S), f('issued', 'Issued', { kind: 'date' }), f('expires', 'Expires', { kind: 'date' }), f('authority', 'Issuing authority')] },
  will: { label: 'Digital will', fields: [f('person', 'Trusted person'), f('contact', 'How to reach them'), f('accounts', 'Accounts they should receive', { multi: true }), f('how', 'How they get access', { multi: true, secret: true, kept: true })] },
};

export function validEntry(x: unknown): x is Entry {
  const e = x as Entry;
  return !!e && typeof e.id === 'string' && e.id.length > 0 && e.id.length <= 64 && typeof e.type === 'string' && Object.hasOwn(TYPES, e.type) && typeof e.title === 'string' && typeof e.notes === 'string'
    && Number.isFinite(e.createdAt) && Number.isFinite(e.updatedAt) && Array.isArray(e.tags) && e.tags.every(t => typeof t === 'string')
    && !!e.fields && typeof e.fields === 'object' && Object.values(e.fields).every(v => typeof v === 'string')
    && Array.isArray(e.history) && e.history.every(h => h && typeof h.field === 'string' && typeof h.value === 'string' && Number.isFinite(h.at));
}
