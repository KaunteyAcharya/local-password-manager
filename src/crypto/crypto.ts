import { argon2id } from '../../vendor/argon2/argon2.umd.min.js';
import { b64, unb64, utf8, random, type Bytes, type Enc } from './bytes';

const s = crypto.subtle;
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export interface KdfParams { memKiB: number; iterations: number; parallelism: number }
export const DEFAULT_KDF: KdfParams = { memKiB: 65536, iterations: 3, parallelism: 1 };

// Bounds stop a hostile backup file from exhausting memory or forcing a trivially weak KDF.
export function assertKdf(p: KdfParams) {
  const ok = (n: number, lo: number, hi: number) => Number.isInteger(n) && n >= lo && n <= hi;
  if (!p || !ok(p.memKiB, 19456, 1048576) || !ok(p.iterations, 2, 20) || !ok(p.parallelism, 1, 4)) throw new Error('KDF parameters out of range');
}

export async function passwordKey(password: string, salt: Bytes, p: KdfParams): Promise<CryptoKey> {
  assertKdf(p);
  const pw = utf8(password.normalize('NFKC'));
  const raw = (await argon2id({ password: pw, salt, parallelism: p.parallelism, iterations: p.iterations, memorySize: p.memKiB, hashLength: 32, outputType: 'binary' })) as Bytes;
  pw.fill(0);
  const k = await aesKey(raw);
  raw.fill(0);
  return k;
}

export async function calibrate(memKiB = DEFAULT_KDF.memKiB, targetMs = 600): Promise<KdfParams> {
  const p = { ...DEFAULT_KDF, memKiB };
  const t0 = Date.now();
  await passwordKey('calibration', random(16), p);
  const per = Math.max(1, Date.now() - t0) / p.iterations;
  p.iterations = Math.min(12, Math.max(3, Math.round(targetMs / per)));
  return p;
}

export const aesKey = (raw: Bytes) => s.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);

async function hkdf(raw: Bytes, salt: Bytes, info: string, alg: 'aes' | 'mac'): Promise<CryptoKey> {
  const base = await s.importKey('raw', raw, 'HKDF', false, ['deriveKey']);
  return s.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: utf8(info) }, base,
    alg === 'aes' ? { name: 'AES-GCM', length: 256 } : { name: 'HMAC', hash: 'SHA-256', length: 256 }, false,
    alg === 'aes' ? ['encrypt', 'decrypt'] : ['sign', 'verify']);
}
export const deriveAes = (raw: Bytes, salt: Bytes, info: string) => hkdf(raw, salt, info, 'aes');
export const deriveMac = (raw: Bytes, salt: Bytes, info: string) => hkdf(raw, salt, info, 'mac');

export async function encrypt(key: CryptoKey, data: Bytes, aad: string): Promise<Enc> {
  const iv = random(12);
  return { iv: b64(iv), ct: b64(await s.encrypt({ name: 'AES-GCM', iv, additionalData: utf8(aad) }, key, data)) };
}
export async function decrypt(key: CryptoKey, e: Enc, aad: string): Promise<Bytes> {
  return new Uint8Array(await s.decrypt({ name: 'AES-GCM', iv: unb64(e.iv), additionalData: utf8(aad) }, key, unb64(e.ct)));
}
export const mac = async (k: CryptoKey, data: string) => b64(await s.sign('HMAC', k, utf8(data)));
export const verifyMac = async (k: CryptoKey, data: string, tag: string) => s.verify('HMAC', k, unb64(tag), utf8(data));

export function newRecoveryKey(): string {
  let bits = 0, acc = 0, out = '';
  for (const byte of random(20)) {
    acc = (acc << 8) | byte; bits += 8;
    while (bits >= 5) { bits -= 5; out += CROCKFORD[(acc >> bits) & 31]; }
    acc &= 0xff;
  }
  return out.match(/.{4}/g)!.join('-');
}
export function normalizeRecovery(k: string): string {
  return k.toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1').replace(/[^0-9A-Z]/g, '');
}
// The recovery key carries 160 random bits, so HKDF is sufficient and it stays usable without WASM.
export async function recoveryKeyKey(k: string, salt: Bytes) {
  const n = normalizeRecovery(k);
  if (n.length !== 32) throw new Error('Recovery key must have 32 characters');
  return deriveAes(utf8(n), salt, 'localvault/recovery/v1');
}

export interface Sealed { epk: string; box: Enc }
const EC = { name: 'ECDH', namedCurve: 'P-256' } as const;

export async function newSealPair() {
  const p = await s.generateKey(EC, true, ['deriveBits']);
  return { pub: b64(await s.exportKey('raw', p.publicKey)), priv: new Uint8Array(await s.exportKey('pkcs8', p.privateKey)) };
}
export const importSealPriv = (b: Bytes) => s.importKey('pkcs8', b, EC, false, ['deriveBits']);

async function sealKey(priv: CryptoKey, pub: string, epk: string, rpk: string) {
  const pk = await s.importKey('raw', unb64(pub), EC, false, []);
  const shared = new Uint8Array(await s.deriveBits({ name: 'ECDH', public: pk }, priv, 256));
  const k = await deriveAes(shared, utf8(epk + '|' + rpk), 'localvault/seal/v1');
  shared.fill(0);
  return k;
}
export async function seal(pub: string, data: Bytes, aad: string): Promise<Sealed> {
  const e = await s.generateKey(EC, false, ['deriveBits']);
  const epk = b64(await s.exportKey('raw', e.publicKey));
  return { epk, box: await encrypt(await sealKey(e.privateKey, pub, epk, pub), data, aad) };
}
export const unseal = async (priv: CryptoKey, pub: string, m: Sealed, aad: string) => decrypt(await sealKey(priv, m.epk, m.epk, pub), m.box, aad);
