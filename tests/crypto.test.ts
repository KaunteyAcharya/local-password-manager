import test from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../src/crypto/crypto';
import { utf8, fromUtf8, random, canonical, b64, unb64 } from '../src/crypto/bytes';
import { parseTotp, totpCode } from '../src/crypto/totp';
import { argon2id } from '../vendor/argon2/argon2.umd.min.js';

test('Argon2id reference vector', async () => {
  // Argon2 reference implementation, v1.3: argon2id t=2 m=65536 p=1 "password" / "somesalt"
  const out = await argon2id({ password: utf8('password'), salt: utf8('somesalt'), parallelism: 1, iterations: 2, memorySize: 65536, hashLength: 32, outputType: 'binary' });
  assert.equal(Buffer.from(out).toString('hex'), '09316115d5cf24ed5a15a31a3ba326e5cf32edc24702987c02b6566f61913cf7');
});

test('AES-GCM binds its context and never repeats an IV', async () => {
  const k = await C.aesKey(random(32)), a = await C.encrypt(k, utf8('hi'), 'ctx'), b = await C.encrypt(k, utf8('hi'), 'ctx');
  assert.equal(fromUtf8(await C.decrypt(k, a, 'ctx')), 'hi');
  assert.notEqual(a.iv, b.iv);
  await assert.rejects(C.decrypt(k, a, 'other'));
});

test('keys are not extractable', async () => {
  await assert.rejects(crypto.subtle.exportKey('raw', await C.aesKey(random(32))));
});

test('sealed box', async () => {
  const p = await C.newSealPair(), q = await C.newSealPair(), m = await C.seal(p.pub, utf8('msg'), 'a');
  assert.equal(fromUtf8(await C.unseal(await C.importSealPriv(p.priv), p.pub, m, 'a')), 'msg');
  await assert.rejects(C.unseal(await C.importSealPriv(q.priv), q.pub, m, 'a'));
  await assert.rejects(C.unseal(await C.importSealPriv(p.priv), p.pub, m, 'b'));
});

test('KDF bounds', () => {
  assert.throws(() => C.assertKdf({ memKiB: 8, iterations: 3, parallelism: 1 }));
  assert.throws(() => C.assertKdf({ memKiB: 65536, iterations: 3000, parallelism: 1 }));
});

test('recovery keys are distinct and tolerant of look-alikes', () => {
  const s = new Set(Array.from({ length: 200 }, C.newRecoveryKey));
  assert.equal(s.size, 200);
  assert.equal(C.normalizeRecovery('o1il-abcd'), '0111ABCD');
});

test('RFC 6238 vectors', async () => {
  const sec = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  const t = parseTotp(`otpauth://totp/A:b?secret=${sec}&digits=8`);
  assert.equal((await totpCode(t, 59e3)).code, '94287082');
  assert.equal((await totpCode(t, 20000000000e3)).code, '65353130');
  const t256 = parseTotp(`otpauth://totp/x?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA&digits=8&algorithm=SHA256`);
  assert.equal((await totpCode(t256, 59e3)).code, '46119246');
  assert.throws(() => parseTotp('not base32!'));
  assert.throws(() => parseTotp('otpauth://hotp/x?secret=AAAA'));
});

test('encoding helpers', () => {
  assert.equal(canonical({ b: 1, a: [undefined, { d: 2, c: undefined }] }), '{"a":[null,{"d":2}],"b":1}');
  const big = random(60000);
  assert.deepEqual(unb64(b64(big)), big);
});
