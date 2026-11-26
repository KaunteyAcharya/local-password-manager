import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { crc32 } from 'node:zlib';

export const sha = b => createHash('sha256').update(b).digest('hex');

export function walk(dir, base = dir) {
  return readdirSync(dir).flatMap(f => { const p = join(dir, f); return statSync(p).isDirectory() ? walk(p, base) : [relative(base, p).replaceAll('\\', '/')]; }).sort();
}

/** Hash of "sha256  path" lines for every file except build-info.js, which carries the hash. */
export function treeHash(files) {
  return sha(Object.keys(files).filter(f => f !== 'build-info.js').sort().map(f => `${sha(files[f])}  ${f}\n`).join(''));
}
export const readTree = dir => Object.fromEntries(walk(dir).map(f => [f, readFileSync(join(dir, f))]));

/** Uncompressed zip with fixed timestamps, so the same input always gives the same bytes. */
export function zip(files) {
  const parts = [], central = [];
  let at = 0;
  for (const name of Object.keys(files).sort()) {
    const data = files[name], n = Buffer.from(name), h = Buffer.alloc(26);
    h.writeUInt16LE(20, 0); h.writeUInt16LE(0x0800, 2); h.writeUInt16LE(0, 4); h.writeUInt16LE(0, 6); h.writeUInt16LE(0x21, 8);
    h.writeUInt32LE(crc32(data), 10); h.writeUInt32LE(data.length, 14); h.writeUInt32LE(data.length, 18); h.writeUInt16LE(n.length, 22);
    parts.push(Buffer.from('504b0304', 'hex'), h, n, data);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(at, 10);
    central.push(Buffer.from('504b01021400', 'hex'), h, tail, n);
    at += 30 + n.length + data.length;
  }
  const c = Buffer.concat(central), end = Buffer.alloc(22), count = Object.keys(files).length;
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(count, 8); end.writeUInt16LE(count, 10); end.writeUInt32LE(c.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, c, end]);
}

export function unzipStored(buf) {
  const out = {};
  let p = 0;
  while (buf.readUInt32LE(p) === 0x04034b50) {
    if (buf.readUInt16LE(p + 8) !== 0) throw new Error('Compressed zip. Extract it and pass the folder instead');
    const size = buf.readUInt32LE(p + 18), nl = buf.readUInt16LE(p + 26), xl = buf.readUInt16LE(p + 28), s = p + 30 + nl + xl;
    out[buf.subarray(p + 30, p + 30 + nl).toString()] = buf.subarray(s, s + size);
    p = s + size;
  }
  return out;
}
