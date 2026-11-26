import type { Bytes } from './bytes';

export interface Totp { secret: Bytes; digits: number; period: number; hash: 'SHA-1' | 'SHA-256' | 'SHA-512' }

export function base32(s: string): Bytes {
  const clean = s.toUpperCase().replace(/[\s=-]/g, '');
  if (!clean || /[^A-Z2-7]/.test(clean)) throw new Error('Invalid TOTP secret');
  const out: number[] = [];
  let acc = 0, bits = 0;
  for (const c of clean) {
    acc = ((acc & 0xff) << 5) | 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c); bits += 5;
    if (bits >= 8) { bits -= 8; out.push((acc >> bits) & 255); }
  }
  return new Uint8Array(out);
}

export function parseTotp(input: string): Totp {
  const t = input.trim();
  if (!/^otpauth:/i.test(t)) return { secret: base32(t), digits: 6, period: 30, hash: 'SHA-1' };
  if (!/^otpauth:\/\/totp\//i.test(t)) throw new Error('Only TOTP is supported');
  const q = new URLSearchParams(t.split('?')[1] ?? ''), digits = +(q.get('digits') ?? 6), period = +(q.get('period') ?? 30);
  const hash = (q.get('algorithm') ?? 'SHA1').toUpperCase().replace(/^SHA-?/, 'SHA-') as Totp['hash'];
  if (![6, 7, 8].includes(digits) || !(period >= 5 && period <= 300) || !['SHA-1', 'SHA-256', 'SHA-512'].includes(hash)) throw new Error('Unsupported TOTP settings');
  return { secret: base32(q.get('secret') ?? ''), digits, period, hash };
}

export async function totpCode(t: Totp, now = Date.now()): Promise<{ code: string; left: number }> {
  const sec = Math.floor(now / 1000), msg = new DataView(new ArrayBuffer(8));
  msg.setBigUint64(0, BigInt(Math.floor(sec / t.period)));
  const k = await crypto.subtle.importKey('raw', t.secret, { name: 'HMAC', hash: t.hash }, false, ['sign']);
  const mac = new DataView(await crypto.subtle.sign('HMAC', k, msg.buffer));
  const n = mac.getUint32(mac.getUint8(mac.byteLength - 1) & 15) & 0x7fffffff;
  return { code: String(n % 10 ** t.digits).padStart(t.digits, '0'), left: t.period - (sec % t.period) };
}
