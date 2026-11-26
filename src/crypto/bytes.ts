export type Bytes = Uint8Array<ArrayBuffer>;
export interface Enc { iv: string; ct: string }

const te = new TextEncoder(), td = new TextDecoder();
export const utf8 = (s: string): Bytes => te.encode(s) as Bytes;
export const fromUtf8 = (b: BufferSource) => td.decode(b);
export const random = (n: number): Bytes => crypto.getRandomValues(new Uint8Array(n));

export function b64(b: Uint8Array | ArrayBuffer): string {
  const u = b instanceof Uint8Array ? b : new Uint8Array(b);
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
}
export const unb64 = (s: string): Bytes => Uint8Array.from(atob(s), c => c.charCodeAt(0));

export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(x => canonical(x ?? null)).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).filter(k => o[k] !== undefined).sort().map(k => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}
export const sha256 = async (s: string) => b64(await crypto.subtle.digest('SHA-256', utf8(s)));
