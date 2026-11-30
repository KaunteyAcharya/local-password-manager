/**
 * Moves an encrypted .lvault export from one screen to a phone camera as a loop of QR codes.
 * The export is already encrypted; this layer only compresses, splits and checks it.
 * Frame bytes: 'L', format 1, 8-byte SHA-256 prefix of the payload, total frames (u16), index (u16), chunk.
 */
import { base45, capacity, unbase45, type Ecl } from './qr';

export const QR_VERSION = 13, QR_ECL: Ecl = 'L';
const HEAD = 14, MAGIC = 0x4c, FORMAT = 1, MAX_FRAMES = 2000;
export const CHUNK = Math.floor(capacity(QR_VERSION, QR_ECL) / 3) * 2 - HEAD;

async function pipe(data: Uint8Array, s: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const out = new Response(new Blob([data as BlobPart]).stream().pipeThrough(s));
  return new Uint8Array(await out.arrayBuffer());
}
const digest8 = async (b: Uint8Array) => new Uint8Array(await crypto.subtle.digest('SHA-256', b as BufferSource)).slice(0, 8);

export async function makeFrames(text: string): Promise<string[]> {
  const payload = await pipe(new TextEncoder().encode(text), new CompressionStream('gzip')), id = await digest8(payload);
  const total = Math.max(1, Math.ceil(payload.length / CHUNK));
  if (total > MAX_FRAMES) throw new Error('This vault is too large to send by QR code. Copy the file instead.');
  const frames: string[] = [];
  for (let i = 0; i < total; i++) {
    const chunk = payload.subarray(i * CHUNK, (i + 1) * CHUNK), f = new Uint8Array(HEAD + chunk.length);
    f.set([MAGIC, FORMAT]); f.set(id, 2); f.set([total >> 8, total & 255, i >> 8, i & 255], 10); f.set(chunk, HEAD);
    frames.push(base45(f));
  }
  return frames;
}

export interface Progress { got: number; total: number }

/** Collects frames in any order and repeats; returns the export text once every frame has arrived and checks out. */
export class Collector {
  private id = ''; private parts: (Uint8Array | undefined)[] = []; got = 0; total = 0;
  /** Returns true when the frame was new and belongs to this transfer. Frames from another transfer restart collection. */
  add(raw: string): boolean {
    let f: Uint8Array;
    try { f = unbase45(raw.trim()); } catch { return false; }
    if (f.length <= HEAD || f[0] !== MAGIC || f[1] !== FORMAT) return false;
    const id = Array.from(f.subarray(2, 10), b => b.toString(16).padStart(2, '0')).join(''), total = f[10] * 256 + f[11], i = f[12] * 256 + f[13];
    if (!total || total > MAX_FRAMES || i >= total) return false;
    if (id !== this.id || total !== this.total) { this.id = id; this.total = total; this.parts = new Array(total); this.got = 0; }
    if (this.parts[i]) return false;
    this.parts[i] = f.slice(HEAD); this.got++;
    return true;
  }
  get done() { return this.total > 0 && this.got === this.total; }
  async result(): Promise<string> {
    if (!this.done) throw new Error('Not all codes have been scanned yet');
    const payload = new Uint8Array(this.parts.reduce((n, p) => n + p!.length, 0));
    let o = 0; for (const p of this.parts) { payload.set(p!, o); o += p!.length; }
    const id = Array.from(await digest8(payload), b => b.toString(16).padStart(2, '0')).join('');
    if (id !== this.id) { this.parts = new Array(this.total); this.got = 0; throw new Error('The scanned data did not check out. Scanning again.'); }
    return new TextDecoder().decode(await pipe(payload, new DecompressionStream('gzip')));
  }
}
