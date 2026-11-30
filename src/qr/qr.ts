/**
 * A small QR Code encoder (ISO/IEC 18004), alphanumeric mode only, for the few versions LocalVault uses.
 * Written here instead of pulling in a dependency; tests check it against the standard's worked examples.
 */
export type Ecl = 'L' | 'M';
// Per version and level: [blocks, codewords per block, data codewords per block], all blocks the same size.
const BLOCKS: Record<string, [number, number, number]> = { '1L': [1, 26, 19], '1M': [1, 26, 16], '2L': [1, 44, 34], '11L': [4, 101, 81], '13L': [4, 133, 107] };
const ALIGN: Record<number, number[]> = { 1: [], 2: [6, 18], 11: [6, 30, 54], 13: [6, 34, 62] };
const ECL_BITS: Record<Ecl, number> = { L: 1, M: 0 };
export const ALNUM = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';

// GF(256) with the QR polynomial 0x11d.
const EXP = new Uint8Array(512), LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++, x = (x << 1) ^ (x & 0x80 ? 0x11d : 0)) { EXP[i] = x; LOG[x] = i; }
for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
const mul = (a: number, b: number) => a && b ? EXP[LOG[a] + LOG[b]] : 0;

/** Reed-Solomon error-correction codewords for one block. */
export function rsEncode(data: ArrayLike<number>, n: number): number[] {
  let gen = [1];
  for (let i = 0; i < n; i++) { const g = new Array(gen.length + 1).fill(0); gen.forEach((c, j) => { g[j] ^= c; g[j + 1] ^= mul(c, EXP[i]); }); gen = g; }
  const r = new Array(n).fill(0);
  for (const d of Array.from(data)) { const f = d ^ r.shift()!; r.push(0); for (let j = 0; j < n; j++) r[j] ^= mul(gen[j + 1], f); }
  return r;
}

/** Data codewords for alphanumeric text, padded to the capacity of the symbol. */
export function dataCodewords(text: string, version: number, ecl: Ecl): number[] {
  const [blocks, , dataPer] = BLOCKS[version + ecl], cap = blocks * dataPer * 8, bits: number[] = [];
  const put = (v: number, n: number) => { for (let i = n - 1; i >= 0; i--) bits.push((v >>> i) & 1); };
  put(0b0010, 4); put(text.length, version < 10 ? 9 : 11);
  for (let i = 0; i < text.length; i += 2) {
    const a = ALNUM.indexOf(text[i]), b = i + 1 < text.length ? ALNUM.indexOf(text[i + 1]) : -2;
    if (a < 0 || b === -1) throw new Error('Character not allowed in a QR alphanumeric segment');
    if (b === -2) put(a, 6); else put(a * 45 + b, 11);
  }
  if (bits.length > cap) throw new Error('Too much data for this QR code');
  put(0, Math.min(4, cap - bits.length));
  while (bits.length % 8) bits.push(0);
  const out: number[] = [];
  for (let i = 0; i < bits.length; i += 8) out.push(bits.slice(i, i + 8).reduce((a, b) => a * 2 + b, 0));
  for (let p = 0; out.length < cap / 8; p ^= 1) out.push(p ? 0x11 : 0xec);
  return out;
}

/** Largest alphanumeric text that fits. */
export const capacity = (version: number, ecl: Ecl) => { const [b, , d] = BLOCKS[version + ecl]; const free = b * d * 8 - 4 - (version < 10 ? 9 : 11); return Math.floor(free / 11) * 2 + (free % 11 >= 6 ? 1 : 0); };

function interleave(data: number[], version: number, ecl: Ecl): number[] {
  const [blocks, total, dataPer] = BLOCKS[version + ecl], ds: number[][] = [], es: number[][] = [];
  for (let b = 0; b < blocks; b++) { const d = data.slice(b * dataPer, (b + 1) * dataPer); ds.push(d); es.push(rsEncode(d, total - dataPer)); }
  const out: number[] = [];
  for (let i = 0; i < dataPer; i++) for (const d of ds) out.push(d[i]);
  for (let i = 0; i < total - dataPer; i++) for (const e of es) out.push(e[i]);
  return out;
}

const MASKS: ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0, (_, y) => y % 2 === 0, x => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => (x * y) % 2 + (x * y) % 3 === 0,
  (x, y) => ((x * y) % 2 + (x * y) % 3) % 2 === 0, (x, y) => ((x + y) % 2 + (x * y) % 3) % 2 === 0,
];

export const formatBits = (ecl: Ecl, mask: number) => { const d = (ECL_BITS[ecl] << 3) | mask; let r = d; for (let i = 0; i < 10; i++) r = (r << 1) ^ ((r >>> 9) * 0x537); return ((d << 10) | r) ^ 0x5412; };
export const versionBits = (v: number) => { let r = v; for (let i = 0; i < 12; i++) r = (r << 1) ^ ((r >>> 11) * 0x1f25); return (v << 12) | r; };

/** Builds the symbol. Returns rows of dark (true) and light modules, without the quiet zone. */
export function encodeQR(text: string, version: number, ecl: Ecl): boolean[][] {
  const size = version * 4 + 17, m = [...Array(size)].map(() => new Array<boolean>(size).fill(false)), fn = m.map(r => r.map(() => false));
  const set = (x: number, y: number, dark: boolean) => { m[y][x] = dark; fn[y][x] = true; };
  for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
    const x = cx + dx, y = cy + dy, d = Math.max(Math.abs(dx), Math.abs(dy));
    if (x >= 0 && x < size && y >= 0 && y < size) set(x, y, d !== 2 && d !== 4);
  }
  const al = ALIGN[version], last = al.length - 1;
  al.forEach((ax, i) => al.forEach((ay, j) => {
    if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) return;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(ax + dx, ay + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }));
  const drawFormat = (bits: number) => {
    const b = (i: number) => ((bits >>> i) & 1) === 1;
    for (let i = 0; i <= 5; i++) set(8, i, b(i));
    set(8, 7, b(6)); set(8, 8, b(7)); set(7, 8, b(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, b(i));
    for (let i = 0; i < 8; i++) set(size - 1 - i, 8, b(i));
    for (let i = 8; i < 15; i++) set(8, size - 15 + i, b(i));
    set(8, size - 8, true);
  };
  drawFormat(0);
  if (version >= 7) { const v = versionBits(version); for (let i = 0; i < 18; i++) { const d = ((v >>> i) & 1) === 1, a = size - 11 + (i % 3), b = Math.floor(i / 3); set(a, b, d); set(b, a, d); } }

  const words = interleave(dataCodewords(text, version, ecl), version, ecl);
  let i = 0, free = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let v = 0; v < size; v++) for (let j = 0; j < 2; j++) {
      const x = right - j, y = ((right + 1) & 2) === 0 ? size - 1 - v : v;
      if (fn[y][x]) continue;
      free++;
      if (i < words.length * 8) { m[y][x] = ((words[i >>> 3] >>> (7 - (i & 7))) & 1) === 1; i++; }
    }
  }
  if (i !== words.length * 8 || free - i > 7) throw new Error('QR layout does not match the codeword count');

  const plain = m.map(r => r.slice());
  let best = plain, bestScore = Infinity;
  for (let k = 0; k < 8; k++) {
    plain.forEach((row, y) => row.forEach((d, x) => { m[y][x] = fn[y][x] ? d : d !== MASKS[k](x, y); }));
    drawFormat(formatBits(ecl, k));
    const s = penalty(m);
    if (s < bestScore) { bestScore = s; best = m.map(r => r.slice()); }
  }
  return best;
}

function penalty(m: boolean[][]): number {
  const n = m.length; let s = 0, dark = 0;
  for (let y = 0; y < n; y++) for (const horiz of [true, false]) {
    let run = 1;
    for (let x = 1; x <= n; x++) {
      const same = x < n && (horiz ? m[y][x] === m[y][x - 1] : m[x][y] === m[x - 1][y]);
      if (same) run++; else { if (run >= 5) s += run - 2; run = 1; }
    }
  }
  for (let y = 0; y < n - 1; y++) for (let x = 0; x < n - 1; x++) { const c = m[y][x]; if (c === m[y][x + 1] && c === m[y + 1][x] && c === m[y + 1][x + 1]) s += 3; }
  for (const row of m) for (const d of row) if (d) dark++;
  return s + Math.floor(Math.abs(dark * 20 - n * n * 10) / (n * n)) * 10;
}

// Base45 (RFC 9285) turns bytes into QR alphanumeric characters: 2 bytes become 3 characters.
export function base45(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 2) {
    if (i + 1 < b.length) { let v = b[i] * 256 + b[i + 1]; s += ALNUM[v % 45]; v = Math.floor(v / 45); s += ALNUM[v % 45] + ALNUM[Math.floor(v / 45)]; }
    else s += ALNUM[b[i] % 45] + ALNUM[Math.floor(b[i] / 45)];
  }
  return s;
}
export function unbase45(s: string): Uint8Array {
  const out: number[] = [], v = (c: string) => { const i = ALNUM.indexOf(c); if (i < 0) throw new Error('Not Base45'); return i; };
  for (let i = 0; i < s.length; i += 3) {
    if (i + 2 < s.length) { const n = v(s[i]) + v(s[i + 1]) * 45 + v(s[i + 2]) * 2025; if (n > 0xffff) throw new Error('Not Base45'); out.push(n >> 8, n & 255); }
    else if (i + 1 < s.length) { const n = v(s[i]) + v(s[i + 1]) * 45; if (n > 255) throw new Error('Not Base45'); out.push(n); }
    else throw new Error('Not Base45');
  }
  return new Uint8Array(out);
}
