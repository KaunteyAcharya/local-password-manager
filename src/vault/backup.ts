import * as C from '../crypto/crypto';
import { utf8, fromUtf8, random, type Enc } from '../crypto/bytes';
import { SCHEMA, validEntry, type Entry, type Slot } from './schema';
import { makeSlot, openSlots, type Method, type Vault } from './vault';

export interface ExportFile { format: 'localvault-export'; version: 1; schema: number; mode: 'vault' | 'passphrase'; ownerId: string; createdAt: number; slots: Slot[]; body: Enc }
const aad = (f: Pick<ExportFile, 'mode' | 'ownerId' | 'createdAt' | 'schema'>) => `export|1|${f.mode}|${f.ownerId}|${f.createdAt}|${f.schema}`;

export async function exportVault(v: Vault, pass: string | null, kdf: C.KdfParams): Promise<string> {
  const base = { format: 'localvault-export' as const, version: 1 as const, schema: SCHEMA, createdAt: Date.now() };
  const body = utf8(JSON.stringify({ entries: await v.all() }));
  let file: ExportFile;
  if (pass === null) {
    const f = { ...base, mode: 'vault' as const, ownerId: v.header.vaultId };
    file = { ...f, slots: v.header.slots, body: await C.encrypt(v.exportKey(), body, aad(f)) };
  } else {
    if (pass.length < 10) throw new Error('Use at least 10 characters for the export passphrase');
    const raw = random(32), f = { ...base, mode: 'passphrase' as const, ownerId: crypto.randomUUID() };
    file = { ...f, slots: [await makeSlot({ kind: 'passphrase', secret: pass }, f.ownerId, raw, kdf)], body: await C.encrypt(await C.deriveAes(raw, utf8(f.ownerId), 'localvault/export/v1'), body, aad(f)) };
    raw.fill(0);
  }
  body.fill(0);
  return JSON.stringify(file);
}

export async function openExport(text: string, secret: string, useRecovery: boolean): Promise<Entry[]> {
  let f: ExportFile;
  try { f = JSON.parse(text); } catch { throw new Error('This is not a LocalVault export file'); }
  if (f?.format !== 'localvault-export' || !Array.isArray(f.slots)) throw new Error('This is not a LocalVault export file');
  if (f.version !== 1 || f.schema > SCHEMA) throw new Error('This export was made by a newer version of LocalVault');
  const m: Method = { kind: f.mode === 'passphrase' ? 'passphrase' : useRecovery ? 'recovery' : 'master', secret };
  const raw = await openSlots(f.slots, m, f.ownerId);
  const k = await C.deriveAes(raw, utf8(f.ownerId), 'localvault/export/v1');
  raw.fill(0);
  const data = await C.decrypt(k, f.body, aad(f)).catch(() => { throw new Error('The export file is damaged or was altered'); });
  const { entries } = JSON.parse(fromUtf8(data));
  data.fill(0);
  if (!Array.isArray(entries) || !entries.every(validEntry)) throw new Error('The export file has invalid entries');
  return entries;
}

export type Policy = 'newer' | 'local' | 'both';
export interface Plan { add: Entry[]; update: Entry[]; same: number; conflicts: number }
const content = (e: Entry) => JSON.stringify([e.type, e.title, Object.entries(e.fields).filter(x => x[1]).sort(), [...e.tags].sort(), e.notes, !!e.deletedAt]);

/** Pure, so the same function powers the dry run and the real import. Losing values always go to history. */
export function planMerge(local: Entry[], incoming: Entry[], policy: Policy): Plan {
  const byId = new Map(local.map(e => [e.id, e]));
  const loginKey = (e: Entry) => e.type === 'login' && e.fields.url && (e.fields.username || e.fields.email)
    ? JSON.stringify([e.title, Object.entries(e.fields).filter(x => x[1] && x[0] !== 'passwordChanged').sort(), e.notes]) : '';
  const known = new Set(local.filter(e => !e.deletedAt).map(loginKey).filter(Boolean));
  const plan: Plan = { add: [], update: [], same: 0, conflicts: 0 };
  for (const inc of incoming) {
    const loc = byId.get(inc.id);
    if (!loc) {
      const k = inc.history.length ? '' : loginKey(inc);
      if (k && known.has(k)) { plan.same++; continue; }
      if (k) known.add(k);
      plan.add.push(inc);
      continue;
    }
    const differs = content(loc) !== content(inc);
    if (differs) plan.conflicts++;
    if (differs && policy === 'both') { plan.add.push({ ...inc, id: crypto.randomUUID(), title: `${inc.title} (imported)` }); continue; }
    const [win, lose] = policy === 'newer' && inc.updatedAt > loc.updatedAt ? [inc, loc] : [loc, inc];
    const history = [...win.history];
    const keep = (field: string, value: string, at: number, current?: string) => {
      if (value && value !== current && !history.some(h => h.field === field && h.value === value)) history.push({ field, value, at });
    };
    for (const h of lose.history) keep(h.field, h.value, h.at);
    for (const [field, value] of Object.entries(lose.fields)) keep(field, value, lose.updatedAt, win.fields[field]);
    keep('notes', lose.notes, lose.updatedAt, win.notes);
    if (history.length === loc.history.length && (win === loc || !differs)) { if (!differs) plan.same++; continue; }
    plan.update.push({ ...win, history });
  }
  return plan;
}
