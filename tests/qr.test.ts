import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ALNUM, base45, dataCodewords, encodeQR, formatBits, rsEncode, unbase45, versionBits } from '../src/qr/qr';
import { CHUNK, Collector, makeFrames, QR_ECL, QR_VERSION } from '../src/qr/transfer';

test('QR codewords match the worked "HELLO WORLD" 1-M example', () => {
  const data = dataCodewords('HELLO WORLD', 1, 'M');
  assert.deepEqual(data, [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17]);
  assert.deepEqual(rsEncode(data, 10), [196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
});

test('QR format and version bits match the standard tables', () => {
  assert.equal(formatBits('L', 0), 0b111011111000100);
  assert.equal(formatBits('M', 0), 0b101010000010010);
  assert.equal(formatBits('L', 4), 0b110011000101111);
  assert.equal(versionBits(7), 0b000111110010010100);
});

test('Base45 round-trips and matches RFC 9285', () => {
  assert.equal(base45(new TextEncoder().encode('AB')), 'BB8');
  assert.equal(base45(new TextEncoder().encode('Hello!!')), '%69 VD92EX0');
  const b = crypto.getRandomValues(new Uint8Array(1001));
  assert.deepEqual(unbase45(base45(b)), b);
  assert.throws(() => unbase45('GGW'));
});

// An independent reader: rebuilds the function-pattern map itself, then checks format, Reed-Solomon and the text.
const GF = (() => { const e = new Uint8Array(512), l = new Uint8Array(256); for (let i = 0, x = 1; i < 255; i++, x = (x << 1) ^ (x & 0x80 ? 0x11d : 0)) { e[i] = x; l[x] = i; } for (let i = 255; i < 512; i++) e[i] = e[i - 255]; return { e, l }; })();
const gmul = (a: number, b: number) => a && b ? GF.e[GF.l[a] + GF.l[b]] : 0;
function readQR(m: boolean[][], blocks: [number, number, number], align: number[]): string {
  const n = m.length, v = (n - 17) / 4, fn = m.map(r => r.map(() => false));
  const mark = (x0: number, y0: number, w: number, h: number) => { for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) if (x >= 0 && y >= 0 && x < n && y < n) fn[y][x] = true; };
  mark(0, 0, 9, 9); mark(n - 8, 0, 8, 9); mark(0, n - 8, 9, 8); mark(6, 0, 1, n); mark(0, 6, n, 1);
  for (const ax of align) for (const ay of align) if (!((ax === 6 && ay === 6) || (ax === 6 && ay === align.at(-1)) || (ax === align.at(-1) && ay === 6))) mark(ax - 2, ay - 2, 5, 5);
  if (v >= 7) { mark(n - 11, 0, 3, 6); mark(0, n - 11, 6, 3); }
  // Format bits, read from both copies.
  const f1 = [...[0, 1, 2, 3, 4, 5, 7, 8].map(y => m[y][8]), ...[7, 5, 4, 3, 2, 1, 0].map(x => m[8][x])];
  const f2 = [...Array.from({ length: 8 }, (_, i) => m[8][n - 1 - i]), ...Array.from({ length: 7 }, (_, i) => m[n - 7 + i][8])];
  const toNum = (bits: boolean[]) => bits.reduce((a, b, i) => a | ((b ? 1 : 0) << i), 0);
  // Both lists hold bits 0..14 in order: f1 around the top-left finder, f2 split between top-right (0..7) and bottom-left (8..14).
  const fmt = toNum(f1);
  assert.equal(fmt, toNum(f2), 'both format copies agree');
  assert.equal(m[n - 8][8], true, 'dark module');
  const mask = [0, 1, 2, 3, 4, 5, 6, 7].find(k => formatBits('L', k) === fmt || formatBits('M', k) === fmt);
  assert.ok(mask !== undefined, 'format bits are valid');
  const MASK = [(x: number, y: number) => (x + y) % 2 === 0, (_: number, y: number) => y % 2 === 0, (x: number) => x % 3 === 0, (x: number, y: number) => (x + y) % 3 === 0,
    (x: number, y: number) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x: number, y: number) => (x * y) % 2 + (x * y) % 3 === 0,
    (x: number, y: number) => ((x * y) % 2 + (x * y) % 3) % 2 === 0, (x: number, y: number) => ((x + y) % 2 + (x * y) % 3) % 2 === 0][mask!];
  const bits: number[] = [];
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let i = 0; i < n; i++) for (let j = 0; j < 2; j++) {
      const x = right - j, y = ((right + 1) & 2) === 0 ? n - 1 - i : i;
      if (!fn[y][x]) bits.push((m[y][x] !== MASK(x, y)) ? 1 : 0);
    }
  }
  const [count, total, dataPer] = blocks, words: number[] = [];
  for (let i = 0; i + 8 <= count * total * 8; i += 8) words.push(bits.slice(i, i + 8).reduce((a, b) => a * 2 + b, 0));
  const data: number[][] = [...Array(count)].map(() => []), ec: number[][] = [...Array(count)].map(() => []);
  let k = 0;
  for (let i = 0; i < dataPer; i++) for (let b = 0; b < count; b++) data[b].push(words[k++]);
  for (let i = 0; i < total - dataPer; i++) for (let b = 0; b < count; b++) ec[b].push(words[k++]);
  for (let b = 0; b < count; b++) {
    const cw = [...data[b], ...ec[b]];
    for (let r = 0; r < total - dataPer; r++) { let s = 0; for (const c of cw) s = gmul(s, GF.e[r]) ^ c; assert.equal(s, 0, `block ${b} syndrome ${r}`); }
  }
  const all = data.flat().flatMap(w => [7, 6, 5, 4, 3, 2, 1, 0].map(i => (w >> i) & 1));
  let p = 0; const take = (c: number) => { let r = 0; for (let i = 0; i < c; i++) r = r * 2 + all[p++]; return r; };
  assert.equal(take(4), 0b0010);
  const len = take(v < 10 ? 9 : 11); let out = '';
  for (let i = 0; i < len; i += 2) { if (i + 1 < len) { const t = take(11); out += ALNUM[Math.floor(t / 45)] + ALNUM[t % 45]; } else out += ALNUM[take(6)]; }
  return out;
}

test('QR symbols read back with valid format, Reed-Solomon and text', () => {
  assert.equal(readQR(encodeQR('HELLO WORLD', 1, 'M'), [1, 26, 16], []), 'HELLO WORLD');
  const s = base45(crypto.getRandomValues(new Uint8Array(400)));
  const m = encodeQR(s, QR_VERSION, QR_ECL);
  assert.equal(m.length, 69);
  assert.equal(readQR(m, [4, 133, 107], [6, 34, 62]), s);
  // Finder pattern corners and timing pattern.
  assert.deepEqual(m[0].slice(0, 8), [true, true, true, true, true, true, true, false]);
  assert.deepEqual(m[6].slice(8, 14), [true, false, true, false, true, false]);
});

test('QR transfer survives shuffled, repeated and foreign frames', async () => {
  const text = JSON.stringify({ format: 'localvault-export', blob: base45(crypto.getRandomValues(new Uint8Array(5000))) });
  const frames = await makeFrames(text);
  assert.ok(frames.length > 3 && frames.every(f => f.length <= 619));
  assert.ok(CHUNK > 380);
  const c = new Collector();
  assert.equal(c.add('NOT A FRAME'), false);
  const other = await makeFrames('something else');
  c.add(other[0]);
  const order = [...frames, ...frames].sort(() => Math.random() - 0.5);
  for (const f of order) { c.add(f); if (c.done) break; }
  assert.ok(c.done);
  assert.equal(await c.result(), text);
});
