import * as C from '../crypto/crypto';
import { b64, unb64, utf8, fromUtf8, random, canonical, sha256, type Bytes } from '../crypto/bytes';
import { SCHEMA, DEFAULT_SETTINGS, TYPES, validEntry, type EntryBlob, type Entry, type Header, type Pending, type Settings, type Slot, type Summary, type Capture, IMPORTED } from './schema';
import { migrate } from './migrations';
import type { Change, Store } from './store';

export type Method = { kind: 'master' | 'recovery' | 'passphrase'; secret: string };
const slotAad = (id: string, s: { id: string; kind: string }) => `slot|${id}|${s.kind}|${s.id}`;

export async function makeSlot(m: Method, ownerId: string, raw: Bytes, kdf: C.KdfParams): Promise<Slot> {
  const salt = random(16), id = crypto.randomUUID(), rec = m.kind === 'recovery';
  const k = rec ? await C.recoveryKeyKey(m.secret, salt) : await C.passwordKey(m.secret, salt, kdf);
  return { id, kind: m.kind, salt: b64(salt), kdf: rec ? null : kdf, wrapped: await C.encrypt(k, raw, slotAad(ownerId, { id, kind: m.kind })) };
}
export async function openSlots(slots: Slot[], m: Method, ownerId: string): Promise<Bytes> {
  for (const s of slots.filter(x => x.kind === m.kind)) {
    const k = s.kind === 'recovery' ? await C.recoveryKeyKey(m.secret, unb64(s.salt)) : await C.passwordKey(m.secret, unb64(s.salt), s.kdf!);
    try { return await C.decrypt(k, s.wrapped, slotAad(ownerId, s)); } catch { /* wrong secret for this slot */ }
  }
  throw new Error(m.kind === 'recovery' ? 'That recovery key is not correct' : 'That password is not correct');
}

async function subkeys(raw: Bytes, vaultId: string) {
  const salt = utf8(vaultId);
  return { wrap: await C.deriveAes(raw, salt, 'localvault/wrap/v1'), mac: await C.deriveMac(raw, salt, 'localvault/mac/v1'), exp: await C.deriveAes(raw, salt, 'localvault/export/v1') };
}

function summarize(e: Entry, domain: string): Summary {
  const x = e.fields;
  return { id: e.id, type: e.type, title: e.title, domain, url: x.url ?? '', username: x.username ?? '', email: x.email ?? '', phone: x.phone ?? '', plan: x.plan ?? '', tags: e.tags, accountCreated: x.accountCreated ?? '', createdAt: e.createdAt, updatedAt: e.updatedAt, deletedAt: e.deletedAt, imported: importedFrom(e) };
}

// Imports written before the tag existed are recognised by the change date that saving here always sets.
function importedFrom(e: Entry): string {
  const t = e.tags.find(x => x.startsWith(IMPORTED));
  if (t) return t.slice(IMPORTED.length);
  return e.type === 'login' && e.fields.password && !e.fields.passwordChanged && !e.fields.keptFromImport ? 'another app' : '';
}

const macInput = (h: Header, hashes: Map<string, string>) => canonical({ header: { ...h, mac: '' }, entries: Object.fromEntries(hashes) });

export class Vault {
  damaged = false;
  unreadable = 0;
  settings: Settings = DEFAULT_SETTINGS;
  private blobs = new Map<string, EntryBlob>();
  private hashes = new Map<string, string>();
  private sums = new Map<string, Summary>();
  private queue: Promise<unknown> = Promise.resolve();

  private constructor(private store: Store, public header: Header, private keys: Awaited<ReturnType<typeof subkeys>>, private sealPriv: CryptoKey, private domainOf: (url: string) => string) {}

  static async create(store: Store, password: string, kdf: C.KdfParams, domainOf = (_: string) => '') {
    if (await store.header()) throw new Error('A vault already exists');
    if (password.length < 10) throw new Error('Use at least 10 characters');
    const raw = random(32), vaultId = crypto.randomUUID(), recoveryKey = C.newRecoveryKey();
    const keys = await subkeys(raw, vaultId), sp = await C.newSealPair();
    const header: Header = {
      format: 'localvault', schema: SCHEMA, vaultId, createdAt: Date.now(),
      slots: [await makeSlot({ kind: 'master', secret: password }, vaultId, raw, kdf), await makeSlot({ kind: 'recovery', secret: recoveryKey }, vaultId, raw, kdf)],
      seal: { pub: sp.pub, priv: await C.encrypt(keys.wrap, sp.priv, `seal|${vaultId}`) },
      settings: await C.encrypt(keys.wrap, utf8(JSON.stringify(DEFAULT_SETTINGS)), `settings|${vaultId}`), mac: '',
    };
    raw.fill(0);
    const v = new Vault(store, header, keys, await C.importSealPriv(sp.priv), domainOf);
    sp.priv.fill(0);
    await v.commit({});
    return { vault: v, recoveryKey };
  }

  static async unlock(store: Store, m: Method, domainOf = (_: string) => '') {
    const stored = await store.header();
    if (!stored) throw new Error('No vault yet');
    if (stored.schema > SCHEMA) throw new Error('This vault was made by a newer version of LocalVault');
    const raw = await openSlots(stored.slots, m, stored.vaultId);
    const keys = await subkeys(raw, stored.vaultId);
    raw.fill(0);
    const blobs = await store.entries(), hashes = new Map<string, string>();
    for (const b of blobs) hashes.set(b.id, await sha256(canonical(b)));
    const macOk = await C.verifyMac(keys.mac, macInput(stored, hashes), stored.mac).catch(() => false);
    if (!macOk && stored.schema !== SCHEMA) throw new Error('Vault integrity check failed');
    const header = migrate(stored);
    // A damaged header must not block access to intact entries, so fall back to a throwaway key.
    let sealPriv: CryptoKey, sealOk = true;
    try {
      const priv = await C.decrypt(keys.wrap, header.seal.priv, `seal|${header.vaultId}`);
      sealPriv = await C.importSealPriv(priv);
      priv.fill(0);
    } catch { sealOk = false; sealPriv = await C.importSealPriv((await C.newSealPair()).priv); }
    const v = new Vault(store, header, keys, sealPriv, domainOf);
    v.damaged = !macOk || !sealOk;
    v.hashes = hashes;
    try { v.settings = { ...DEFAULT_SETTINGS, ...JSON.parse(fromUtf8(await C.decrypt(keys.wrap, header.settings, `settings|${header.vaultId}`))) }; } catch { v.damaged = true; }
    for (const b of blobs) {
      v.blobs.set(b.id, b);
      try { const e = await v.open(b); v.sums.set(e.id, v.sum(e)); } catch { v.unreadable++; v.damaged = true; }
    }
    if (header !== stored) await v.commit({});
    return v;
  }

  private sum = (e: Entry) => summarize(e, this.domainOf(e.fields.url ?? ''));
  private aad = (what: string, id: string) => `${what}|${this.header.vaultId}|${id}|1`;

  private async open(b: EntryBlob): Promise<Entry> {
    const raw = await C.decrypt(this.keys.wrap, b.key, this.aad('entrykey', b.id));
    const k = await C.aesKey(raw);
    raw.fill(0);
    const data = await C.decrypt(k, b.data, this.aad('entry', b.id));
    const e = JSON.parse(fromUtf8(data));
    data.fill(0);
    if (!validEntry(e) || e.id !== b.id) throw new Error('Bad entry');
    return e;
  }
  private async sealEntry(e: Entry): Promise<EntryBlob> {
    // Trailing spaces pad to 256-byte steps so ciphertext length reveals little.
    const json = utf8(JSON.stringify(e)), data = new Uint8Array(Math.ceil((json.length + 1) / 256) * 256).fill(32);
    data.set(json);
    const raw = random(32), k = await C.aesKey(raw);
    const b: EntryBlob = { v: 1, id: e.id, key: await C.encrypt(this.keys.wrap, raw, this.aad('entrykey', e.id)), data: await C.encrypt(k, data, this.aad('entry', e.id)) };
    raw.fill(0); json.fill(0); data.fill(0);
    return b;
  }

  private async commit(c: Change, header = this.header, settings?: Settings) {
    const hashes = new Map(this.hashes);
    for (const b of c.put ?? []) hashes.set(b.id, await sha256(canonical(b)));
    for (const i of c.del ?? []) hashes.delete(i);
    const h = { ...header };
    if (settings) h.settings = await C.encrypt(this.keys.wrap, utf8(JSON.stringify(settings)), `settings|${h.vaultId}`);
    h.mac = await C.mac(this.keys.mac, macInput(h, hashes));
    await this.store.commit({ ...c, header: h });
    this.header = h; this.hashes = hashes;
    if (settings) this.settings = settings;
    for (const b of c.put ?? []) this.blobs.set(b.id, b);
    for (const i of c.del ?? []) { this.blobs.delete(i); this.sums.delete(i); }
  }
  private run<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.queue.then(() => {
      if (this.damaged) throw new Error('The vault is read-only until you repair it');
      return fn();
    });
    this.queue = p.catch(() => {});
    return p;
  }

  list = () => [...this.sums.values()];
  async get(id: string): Promise<Entry> {
    const b = this.blobs.get(id);
    if (!b) throw new Error('Entry not found');
    return this.open(b);
  }
  async all(): Promise<Entry[]> {
    const out: Entry[] = [];
    for (const b of this.blobs.values()) try { out.push(await this.open(b)); } catch { /* counted in unreadable */ }
    return out;
  }

  /** Folds duplicate entries into the most recently updated one. The others go to the trash and their passwords into its history. */
  merge(ids: string[]): Promise<Entry> {
    return this.run(async () => {
      const list = await Promise.all([...new Set(ids)].map(id => this.get(id)));
      if (list.length < 2 || list.some(e => e.deletedAt || e.type !== list[0].type)) throw new Error('Pick two or more entries of the same type');
      list.sort((a, b) => b.updatedAt - a.updatedAt);
      const [base, ...rest] = list, now = Date.now();
      const e: Entry = { ...base, fields: { ...base.fields }, tags: [...base.tags], history: [...base.history], updatedAt: now };
      for (const o of rest) {
        for (const [k, val] of Object.entries(o.fields)) if (val && !e.fields[k]) e.fields[k] = val;
        for (const d of TYPES[e.type].fields) if (d.kept && o.fields[d.key] && o.fields[d.key] !== e.fields[d.key] && !e.history.some(x => x.field === d.key && x.value === o.fields[d.key])) e.history.push({ field: d.key, value: o.fields[d.key], at: o.updatedAt });
        e.history.push(...o.history);
        e.tags = [...new Set([...e.tags, ...o.tags])];
        if (o.notes && !e.notes.includes(o.notes)) e.notes = [e.notes, o.notes].filter(Boolean).join('\n');
      }
      e.history.sort((a, b) => a.at - b.at);
      if (!validEntry(e)) throw new Error('Invalid entry');
      const gone = rest.map(o => ({ ...o, deletedAt: now }));
      await this.commit({ put: await Promise.all([e, ...gone].map(x => this.sealEntry(x))) }, this.header);
      for (const x of [e, ...gone]) this.sums.set(x.id, this.sum(x));
      return e;
    });
  }

  save(input: Partial<Entry> & Pick<Entry, 'type' | 'title' | 'fields'>): Promise<Entry> {
    return this.run(async () => {
      const now = Date.now(), old = input.id && this.blobs.has(input.id) ? await this.get(input.id) : undefined;
      const e: Entry = { id: old?.id ?? crypto.randomUUID(), type: old?.type ?? input.type, title: input.title, fields: { ...input.fields }, tags: input.tags ?? [], notes: input.notes ?? '', createdAt: old?.createdAt ?? now, updatedAt: now, history: [...(old?.history ?? [])], deletedAt: old?.deletedAt };
      if (!validEntry(e)) throw new Error('Invalid entry');
      if (old) for (const d of TYPES[e.type].fields) {
        const was = old.fields[d.key];
        if (d.kept && was && was !== e.fields[d.key]) e.history.push({ field: d.key, value: was, at: now });
      }
      if (e.type === 'login' && e.fields.password && e.fields.password !== old?.fields.password && (!e.fields.passwordChanged || e.fields.passwordChanged === old?.fields.passwordChanged))
        e.fields.passwordChanged = new Date(now).toISOString().slice(0, 10);
      await this.commit({ put: [await this.sealEntry(e)] }, this.header, old ? undefined : { ...this.settings, newSinceExport: this.settings.newSinceExport + 1 });
      this.sums.set(e.id, this.sum(e));
      return e;
    });
  }
  putMany(list: Entry[]) {
    return this.run(async () => {
      const put: EntryBlob[] = [];
      for (const e of list) { if (!validEntry(e)) throw new Error('Invalid entry'); put.push(await this.sealEntry(e)); }
      await this.commit({ put }, this.header, { ...this.settings, newSinceExport: this.settings.newSinceExport + list.length });
      for (const e of list) this.sums.set(e.id, this.sum(e));
    });
  }
  trash(id: string, deleted: boolean) {
    return this.run(async () => {
      const e = await this.get(id);
      e.deletedAt = deleted ? Date.now() : undefined;
      e.updatedAt = Date.now();
      await this.commit({ put: [await this.sealEntry(e)] });
      this.sums.set(id, this.sum(e));
    });
  }
  purge = (id: string) => this.run(() => this.commit({ del: [id] }));
  setSettings = (s: Partial<Settings>) => this.run(() => this.commit({}, this.header, { ...this.settings, ...s }));

  async repair() {
    const bad: string[] = [];
    for (const b of this.blobs.values()) try { await this.open(b); } catch { bad.push(b.id); }
    // Sealing keys may have been swapped by whoever altered the header, so replace them.
    const sp = await C.newSealPair();
    const priv = await C.importSealPriv(sp.priv);
    await this.commit({ del: bad }, { ...this.header, seal: { pub: sp.pub, priv: await C.encrypt(this.keys.wrap, sp.priv, `seal|${this.header.vaultId}`) } }, this.settings);
    sp.priv.fill(0);
    this.sealPriv = priv;
    this.damaged = false;
    this.unreadable = 0;
    return bad.length;
  }

  /** Re-wraps the vault key. Any existing unlock method authorises it. */
  rekey(auth: Method, next: { password?: string; recovery?: boolean; kdf: C.KdfParams }): Promise<string | null> {
    return this.run(async () => {
      if (next.password !== undefined && next.password.length < 10) throw new Error('Use at least 10 characters');
      const raw = await openSlots(this.header.slots, auth, this.header.vaultId);
      let slots = this.header.slots, rk: string | null = null;
      if (next.password !== undefined) slots = [await makeSlot({ kind: 'master', secret: next.password }, this.header.vaultId, raw, next.kdf), ...slots.filter(s => s.kind !== 'master')];
      if (next.recovery) { rk = C.newRecoveryKey(); slots = [...slots.filter(s => s.kind !== 'recovery'), await makeSlot({ kind: 'recovery', secret: rk }, this.header.vaultId, raw, next.kdf)]; }
      raw.fill(0);
      await this.commit({}, { ...this.header, slots });
      return rk;
    });
  }

  async pending(): Promise<{ items: Pending[]; bad: string[] }> {
    const items: Pending[] = [], bad: string[] = [];
    for (const p of await this.store.pending()) {
      try { items.push({ ...(JSON.parse(fromUtf8(await C.unseal(this.sealPriv, this.header.seal.pub, p.sealed, `pending|${p.id}|${p.at}`))) as Capture), id: p.id }); } catch { bad.push(p.id); }
    }
    return { items, bad };
  }
  exportKey = () => this.keys.exp;
}

export async function sealPending(header: Header, c: Capture) {
  const id = crypto.randomUUID(), at = c.at;
  return { id, at, sealed: await C.seal(header.seal.pub, utf8(JSON.stringify(c)), `pending|${id}|${at}`) };
}
