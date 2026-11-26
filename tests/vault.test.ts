import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/vault/store';
import { Vault, sealPending } from '../src/vault/vault';
import { exportVault, openExport, planMerge } from '../src/vault/backup';
import { migrate } from '../src/vault/migrations';
import { importPlain } from '../src/vault/importers';
import { health } from '../src/vault/health';
import { domainOf } from '../src/lib/domain';
import { TYPES, type Entry, type Header } from '../src/vault/schema';

const KDF = { memKiB: 19456, iterations: 2, parallelism: 1 };
const PW = 'correct horse battery';
let n = 0;
async function fresh() {
  const store = new Store(`t${n++}`);
  return { store, ...(await Vault.create(store, PW, KDF, domainOf)) };
}
const login = (title: string, fields: Record<string, string>) => ({ type: 'login' as const, title, fields });
const entry = (o: Partial<Entry>): Entry => ({ id: 'x', type: 'login', title: 'T', fields: {}, tags: [], notes: '', createdAt: 1, updatedAt: 1, history: [], ...o });

test('create, save, then unlock by password and by recovery key', async () => {
  const { store, vault, recoveryKey } = await fresh();
  assert.match(recoveryKey, /^([0-9A-HJKMNP-TV-Z]{4}-){7}[0-9A-HJKMNP-TV-Z]{4}$/);
  const e = await vault.save(login('GitHub', { url: 'https://github.com/join', password: 'pw1' }));
  for (const m of [{ kind: 'master', secret: PW }, { kind: 'recovery', secret: recoveryKey.toLowerCase().replaceAll('-', ' ') }] as const) {
    const v = await Vault.unlock(store, m, domainOf);
    assert.equal(v.damaged, false);
    assert.equal((await v.get(e.id)).fields.password, 'pw1');
    assert.equal(v.list()[0].domain, 'github.com');
  }
  await assert.rejects(Vault.unlock(store, { kind: 'master', secret: 'wrong password' }), /not correct/);
  await assert.rejects(Vault.create(store, PW, KDF), /already exists/);
});

test('nothing readable is stored', async () => {
  const { store, vault } = await fresh();
  await vault.save({ ...login('SecretTitle', { url: 'https://hush.example', username: 'bobby', password: 'pw1' }), notes: 'privnote', tags: ['tagx'] });
  await vault.setSettings({ neverSave: ['never.example'] });
  await store.addPending(await sealPending(vault.header, { kind: 'signup', username: 'bobby', email: '', phone: '', password: 'pw2secret', url: 'https://hush.example', topUrl: '', domain: 'hush.example', frame: false, incognito: false, at: 1 }));
  const dump = JSON.stringify([await store.header(), await store.entries(), await store.pending()]);
  for (const s of ['SecretTitle', 'hush', 'bobby', 'privnote', 'tagx', 'never.example', 'pw2secret', '"login"']) assert.ok(!dump.includes(s), s);
});

test('old passwords go to history', async () => {
  const { vault } = await fresh();
  const e = await vault.save(login('A', { password: 'one' }));
  await vault.save({ ...e, fields: { password: 'two' } });
  const got = await vault.save({ ...e, fields: { password: 'three' } });
  assert.deepEqual(got.history.map(h => h.value), ['one', 'two']);
  assert.equal(got.id, e.id);
});

test('every kept field is recorded for every type', async () => {
  const { vault } = await fresh();
  for (const [type, t] of Object.entries(TYPES)) {
    const kept = t.fields.filter(f => f.kept);
    const e = await vault.save({ type: type as any, title: type, fields: Object.fromEntries(kept.map(f => [f.key, 'old'])) });
    const u = await vault.save({ ...e, fields: {} });
    assert.equal(u.history.length, kept.length, type);
  }
});

test('tampering is detected, intact entries stay readable, repair works', async () => {
  const { store, vault } = await fresh();
  const a = await vault.save(login('A', { password: 'a' })), b = await vault.save(login('B', { password: 'b' }));
  const blob = (await store.entries()).find(x => x.id === a.id)!;
  blob.data.ct = 'AAAA' + blob.data.ct.slice(4);
  await store.commit({ put: [blob] });
  const v = await Vault.unlock(store, { kind: 'master', secret: PW });
  assert.equal(v.damaged, true);
  assert.equal(v.unreadable, 1);
  assert.equal((await v.get(b.id)).fields.password, 'b');
  await assert.rejects(v.save(login('C', {})), /read-only/);
  assert.equal(await v.repair(), 1);
  assert.equal((await Vault.unlock(store, { kind: 'master', secret: PW })).damaged, false);
});

test('deleted entry, swapped ciphertexts and swapped sealing key are detected', async () => {
  for (const attack of ['delete', 'swap', 'seal']) {
    const { store, vault } = await fresh(), other = await fresh();
    await vault.save(login('A', { password: 'a' })); await vault.save(login('B', { password: 'b' }));
    const [x, y] = await store.entries(), h = (await store.header())!;
    if (attack === 'delete') await store.commit({ del: [x.id] });
    if (attack === 'swap') await store.commit({ put: [{ ...x, id: y.id }, { ...y, id: x.id }] });
    if (attack === 'seal') await store.commit({ header: { ...h, seal: { ...h.seal, pub: other.vault.header.seal.pub } } });
    const v = await Vault.unlock(store, { kind: 'master', secret: PW });
    assert.equal(v.damaged, true, attack);
    if (attack === 'swap') assert.equal(v.unreadable, 2);
  }
});

test('pending captures can be sealed while locked and opened after unlock', async () => {
  const { store } = await fresh();
  const header = (await store.header())!;
  await store.addPending(await sealPending(header, { kind: 'signup', username: 'u', email: '', phone: '', password: 'sealed', url: '', topUrl: '', domain: 'd', frame: false, incognito: false, at: 5 }));
  const junk = (await sealPending(header, { password: 'x', at: 6 } as any)); junk.sealed.box.ct = 'AAAA' + junk.sealed.box.ct.slice(4);
  await store.addPending(junk);
  const p = await (await Vault.unlock(store, { kind: 'master', secret: PW })).pending();
  assert.equal(p.items[0].password, 'sealed');
  assert.deepEqual(p.bad, [junk.id]);
});

test('rekey replaces password and recovery key', async () => {
  const { store, vault, recoveryKey } = await fresh();
  const rk = await vault.rekey({ kind: 'recovery', secret: recoveryKey }, { password: 'another long one', recovery: true, kdf: KDF });
  await assert.rejects(Vault.unlock(store, { kind: 'master', secret: PW }));
  await assert.rejects(Vault.unlock(store, { kind: 'recovery', secret: recoveryKey }));
  await Vault.unlock(store, { kind: 'master', secret: 'another long one' });
  await Vault.unlock(store, { kind: 'recovery', secret: rk! });
});

test('concurrent saves keep the integrity tag valid', async () => {
  const { store, vault } = await fresh();
  await Promise.all(Array.from({ length: 20 }, (_, i) => vault.save(login(`E${i}`, { password: `${i}` }))));
  const v = await Vault.unlock(store, { kind: 'master', secret: PW });
  assert.equal(v.damaged, false);
  assert.equal(v.list().length, 20);
});

test('export round trips in both modes and rejects tampering', async () => {
  const { vault, recoveryKey } = await fresh();
  const e = await vault.save(login('A', { password: 'a' }));
  const own = await exportVault(vault, null, KDF), pass = await exportVault(vault, 'export passphrase', KDF);
  assert.ok(!own.includes('"A"') && !pass.includes('"A"'));
  assert.deepEqual((await openExport(own, PW, false))[0], JSON.parse(JSON.stringify(e)));
  assert.equal((await openExport(own, recoveryKey, true))[0].id, e.id);
  assert.equal((await openExport(pass, 'export passphrase', false))[0].id, e.id);
  await assert.rejects(openExport(pass, 'nope nope nope', false), /not correct/);
  const bad = JSON.parse(pass); bad.createdAt++;
  await assert.rejects(openExport(JSON.stringify(bad), 'export passphrase', false), /damaged/);
  const dos = JSON.parse(pass); dos.slots[0].kdf.memKiB = 1 << 30;
  await assert.rejects(openExport(JSON.stringify(dos), 'export passphrase', false), /out of range/);
  await assert.rejects(openExport('[]', 'x', false), /not a LocalVault/);
});

test('merge plan', () => {
  const loc = entry({ id: 'a', fields: { password: 'local' }, updatedAt: 10 }), inc = entry({ id: 'a', fields: { password: 'in' }, updatedAt: 20 });
  const newer = planMerge([loc], [inc], 'newer');
  assert.equal(newer.update[0].fields.password, 'in');
  assert.equal(newer.update[0].history[0].value, 'local');
  const keep = planMerge([loc], [inc], 'local');
  assert.equal(keep.update[0].fields.password, 'local');
  assert.equal(keep.update[0].history[0].value, 'in');
  const both = planMerge([loc], [inc], 'both');
  assert.notEqual(both.add[0].id, 'a');
  assert.deepEqual(planMerge([loc], [loc], 'newer'), { add: [], update: [], same: 1, conflicts: 0 });
  assert.equal(planMerge(newer.update, [inc], 'newer').update.length, 0);
});

test('importing the same CSV twice adds nothing new', () => {
  const csv = 'name,url,username,password,note\nA,https://a.com,bob,"p,""1",hi\n';
  const first = planMerge([], importPlain(csv), 'newer');
  assert.equal(first.add[0].fields.password, 'p,"1');
  assert.equal(planMerge(first.add, importPlain(csv), 'newer').same, 1);
});

test('importers', () => {
  assert.equal(importPlain('"Account","Login Name","Password","Web Site","Comments"\r\n"K","u","p","https://k.com","multi\nline"')[0].notes, 'multi\nline');
  assert.equal(importPlain('folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\nf,,login,B,,,0,https://b.com,u,p,JBSW\n,,note,N,body,,0,,,,')[1].fields.body, 'body');
  const bw = importPlain(JSON.stringify({ encrypted: false, items: [{ type: 1, name: 'B', login: { username: 'a@b.co', password: 'p', uris: [{ uri: 'https://b.com' }] }, passwordHistory: [{ password: 'old', lastUsedDate: '2024-01-01' }] }, { type: 3, name: 'C', card: { number: '4' } }] }));
  assert.equal(bw[0].history[0].value, 'old');
  assert.equal(bw[0].fields.email, 'a@b.co');
  assert.equal(bw[1].type, 'card');
  assert.throws(() => importPlain('{"encrypted":true}'), /encrypted/);
  assert.throws(() => importPlain('a,b\n1,2'), /password column/);
});

test('migrations run in order and refuse newer vaults', () => {
  const h = { format: 'localvault', schema: 1 } as Header;
  const out = migrate(h, { 1: x => ({ ...x, vaultId: 'm1' }), 2: x => ({ ...x, vaultId: x.vaultId + 'm2' }) }, 3);
  assert.equal(out.schema, 3);
  assert.equal(out.vaultId, 'm1m2');
  assert.equal(h.schema, 1);
  assert.throws(() => migrate({ ...h, schema: 9 }), /newer/);
  assert.throws(() => migrate(h, {}, 2), /No migration/);
});

test('health checks', () => {
  const now = Date.parse('2026-01-01');
  const h = health([
    entry({ id: '1', title: 'One', fields: { url: 'https://a.com', username: 'U', password: 'same', passwordChanged: '2024-01-01' }, updatedAt: 1 }),
    entry({ id: '2', title: 'Two', fields: { url: 'https://www.a.com/x', username: 'u', password: 'same', totp: 'x', recoveryEmail: 'r', passwordChanged: '2025-12-01' }, updatedAt: now }),
  ], () => 1, domainOf, now);
  assert.equal(h.reused.length, 2); assert.equal(h.duplicate.length, 2); assert.equal(h.weak.length, 2);
  assert.deepEqual([h.old, h.no2fa, h.noRecovery, h.stale].map(x => x.map(i => i.id)), [['1'], ['1'], ['1'], ['1']]);
});

test('registrable domain', () => {
  assert.equal(domainOf('https://login.foo.co.uk/x'), 'foo.co.uk');
  assert.equal(domainOf('https://me.github.io'), 'me.github.io');
  assert.equal(domainOf('javascript://x'), '');
});

test('merge keeps one entry, fills gaps and keeps the other password in history', async () => {
  const { vault: v } = await fresh();
  const a = await v.save({ type: 'login', title: 'ig', fields: { url: 'https://instagram.com', password: 'old-1' } });
  await new Promise(r => setTimeout(r, 5));
  const b = await v.save({ type: 'login', title: 'ig', fields: { url: 'https://instagram.com', email: 'me@x.co', password: 'new-2' } });
  const m = await v.merge([a.id, b.id]);
  assert.equal(m.id, b.id); assert.equal(m.fields.email, 'me@x.co'); assert.equal(m.fields.password, 'new-2');
  assert.ok(m.history.some(x => x.value === 'old-1'));
  assert.ok((await v.get(a.id)).deletedAt);
});

test('Google Password Manager CSV export', () => {
  const csv = 'name,url,username,password,note\r\ninstagram.com,https://www.instagram.com/,me@x.co,pw-1,\r\n"Bank, main",https://bank.example/login,u42,"p,""q""",my note\r\nandroid app,android://abc@com.app/,u,pw-3,\r\n';
  const e = importPlain(csv);
  assert.deepEqual(e.map(x => [x.title, x.fields.url, x.fields.username, x.fields.email ?? '', x.fields.password, x.notes]), [
    ['instagram.com', 'https://www.instagram.com/', 'me@x.co', 'me@x.co', 'pw-1', ''],
    ['Bank, main', 'https://bank.example/login', 'u42', '', 'p,"q"', 'my note'],
    ['android app', 'android://abc@com.app/', 'u', '', 'pw-3', ''],
  ]);
});
